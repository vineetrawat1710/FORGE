import { useEffect, useState } from 'react'
import Markdown from 'react-markdown'
import { ArrowRight, Check, Copy, Download, ExternalLink, Globe, ListChecks, Pencil, Plus, Sparkles, Upload } from 'lucide-react'
import { api } from '../../api'
import type { CollectionDocs, CollectionSummary, DocsDraft, DocsRequest } from '../../types/api'
import { addSampleCollection } from '../../utils/sampleCollection'
import { requestImportCollection, requestNewCollection } from './EmptyBits'
import { notify } from '../../workspaces'
import { DocsView, Endpoint, docsToMarkdown } from './DocsView'

type Props = { collections: CollectionSummary[]; initialCollectionId?: string | null; onAddRequest?: (collectionId: string) => void; onOpenCheck?: () => void }

const EXAMPLE: DocsRequest = {
  id: 'example', folder_id: null, name: 'Get an order', method: 'GET', url: '{{base_url}}/orders/{{order_id}}',
  description: 'Returns one order with its line items, totals and shipping status.',
  headers: [], query: [{ key: 'expand', value: 'items', description: 'Include the line items', enabled: true }],
  body: null, body_type: 'none', auth: { type: 'bearer' },
  examples: [{ name: 'OK', status_code: 200, reason: 'OK', body: JSON.stringify({ id: 'ord_1042', status: 'shipped', total: 84.5, currency: 'USD', items: [{ sku: 'HAT-01', qty: 2 }] }, null, 2) }],
}

/** Nothing to document yet: what to do next, beside a real endpoint as readers will see it. */
function DocsStart({ collectionName, canEdit, onAddRequest, onOpenCheck }: { collectionName?: string; canEdit: boolean; onAddRequest?: () => void; onOpenCheck?: () => void }) {
  const [adding, setAdding] = useState(false)
  const [failed, setFailed] = useState('')
  const [lang, setLang] = useState<'curl' | 'fetch' | 'python' | 'httpie'>('curl')
  const sample = async () => {
    setAdding(true); setFailed('')
    try { await addSampleCollection() } catch (e) { setFailed(e instanceof Error ? e.message : 'Could not add the sample.') } finally { setAdding(false) }
  }
  return (
    <div className="docs-start">
      <div className="docs-start-steps">
        <h2>{collectionName ? `${collectionName} has nothing to document yet` : 'Docs are written from your requests'}</h2>
        <p>{collectionName ? 'Each request you add becomes a section of this page, with its parameters, body and code samples.' : 'Put requests in a collection and this page lays them out: every endpoint, its parameters, body, sample responses and code.'}</p>
        <ol>
          <li>
            <b>{collectionName ? 'Add the first request' : 'Start a collection'}</b>
            <span>{collectionName ? 'Or let API Check read your API docs and fill it for you.' : 'Make one, import a Postman or OpenAPI file, or add our small sample.'}</span>
            {canEdit && <div className="docs-start-actions">
              {collectionName ? <>
                <button type="button" className="primary-button" onClick={onAddRequest}><Plus size={13} /> Add a request</button>
                <button type="button" className="outline-button" onClick={onOpenCheck}><ListChecks size={13} /> Build it with API Check</button>
              </> : <>
                <button type="button" className="primary-button" disabled={adding} onClick={() => void sample()}><Sparkles size={13} /> {adding ? 'Adding…' : 'Add the sample'}</button>
                <button type="button" className="outline-button" onClick={requestImportCollection}><Upload size={13} /> Import</button>
                <button type="button" className="outline-button" onClick={requestNewCollection}><Plus size={13} /> New collection</button>
              </>}
            </div>}
            {failed && <small role="alert" className="docs-start-error">{failed}</small>}
          </li>
          <li><b>Describe it</b><span>Write a line per request, or let Forge AI draft the overview and descriptions. You review them before anything is saved.</span></li>
          <li><b>Publish a link</b><span>Anyone with the link can read the docs without an account. Keys and tokens are hidden.</span></li>
        </ol>
        {!collectionName && onOpenCheck && <button type="button" className="docs-start-check" onClick={onOpenCheck}>Have an OpenAPI file or a docs page? API Check builds the collection <ArrowRight size={13} /></button>}
      </div>
      <figure className="docs-start-example">
        <figcaption>Each request becomes a section like this</figcaption>
        <div className="docs-start-frame">
          <Endpoint r={EXAMPLE} collectionAuth={null} lang={lang} setLang={setLang} editable={false} />
        </div>
      </figure>
    </div>
  )
}

export const publicDocsLink = (id: string) => `${window.location.origin}/documentation/${id}`

export function DocsPanel({ collections, initialCollectionId, onAddRequest, onOpenCheck }: Props) {
  const [collectionId, setCollectionId] = useState(initialCollectionId || collections[0]?.id || '')
  const [docs, setDocs] = useState<CollectionDocs | null>(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<DocsDraft | null>(null)
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [overviewDraft, setOverviewDraft] = useState<string | null>(null)
  const [drafting, setDrafting] = useState(false)
  const [editingOverview, setEditingOverview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const load = async (id = collectionId) => {
    if (!id) return
    setError('')
    try { setDocs(await api.docs.get(id)) } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the docs.') }
  }
  useEffect(() => { setDocs(null); setDraft(null); setEditingOverview(null); void load(collectionId) }, [collectionId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!collectionId && collections[0]) setCollectionId(collections[0].id) }, [collections, collectionId])

  const writeWithAI = async () => {
    setDrafting(true); setError('')
    try {
      const d = await api.docs.draft(collectionId)
      if (!d.descriptions.length && !d.overview) { notify(d.message || 'Nothing is missing.'); return }
      setDraft(d); setPicked(Object.fromEntries(d.descriptions.map(x => [x.id, x.description]))); setOverviewDraft(d.overview)
    } catch (e) { setError(e instanceof Error ? e.message : 'The AI could not write the docs.') } finally { setDrafting(false) }
  }
  const saveDraft = async () => {
    setBusy(true)
    try {
      const r = await api.docs.save(collectionId, { ...(overviewDraft !== null && draft?.overview ? { overview: overviewDraft } : {}), descriptions: picked })
      setDraft(null); notify(`Saved ${r.saved} change${r.saved === 1 ? '' : 's'} to the docs.`); await load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save.') } finally { setBusy(false) }
  }
  const saveOverview = async () => {
    if (editingOverview === null) return
    setBusy(true)
    try { await api.docs.save(collectionId, { overview: editingOverview }); setEditingOverview(null); await load() } catch (e) { setError(e instanceof Error ? e.message : 'Could not save.') } finally { setBusy(false) }
  }
  const togglePublish = async () => {
    if (!docs) return
    setBusy(true)
    try {
      if (docs.collection.public_id) {
        if (!window.confirm('Unpublish these docs? The public link stops working.')) return
        await api.docs.unpublish(collectionId); notify('The docs are private again.')
      } else {
        const r = await api.docs.publish(collectionId)
        void navigator.clipboard?.writeText(publicDocsLink(r.public_id)).then(() => setCopied(true))
        notify('Published. The public link is copied.')
      }
      await load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not change publishing.') } finally { setBusy(false) }
  }
  const exportMarkdown = () => {
    if (!docs) return
    const url = URL.createObjectURL(new Blob([docsToMarkdown(docs)], { type: 'text/markdown' }))
    const a = document.createElement('a'); a.href = url; a.download = `${docs.collection.name} docs.md`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const missing = docs ? docs.requests.filter(r => !r.description).length + (docs.collection.overview ? 0 : 1) : 0
  const link = docs?.collection.public_id ? publicDocsLink(docs.collection.public_id) : null
  const hasRequests = !!docs?.requests.length

  return (
    <main className="runner-panel docs-panel">
      <header className="runner-head docs-head">
        <div>
          <h1>Documentation</h1>
          <p>Every endpoint of a collection on one page, with code samples. {docs?.can_edit && hasRequests ? 'Write it yourself or let Forge AI draft what’s missing, then publish a read-only link.' : ''}</p>
        </div>
        <div className="docs-actions">
          {collections.length > 0 && <select value={collectionId} onChange={e => setCollectionId(e.target.value)} aria-label="Collection">
            {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>}
          {docs?.can_edit && hasRequests && <button type="button" className="outline-button" disabled={drafting || !missing} title={missing ? undefined : 'Every endpoint has a description'} onClick={() => void writeWithAI()}>
            <Sparkles size={13} /> {drafting ? 'Writing…' : missing ? `Write docs with AI (${missing} missing)` : 'All documented'}</button>}
          {hasRequests && <button type="button" className="outline-button" onClick={exportMarkdown}><Download size={13} /> Markdown</button>}
          {docs?.can_edit && (hasRequests || link) && <button type="button" className={link ? 'outline-button' : 'primary-button'} disabled={busy} onClick={() => void togglePublish()}><Globe size={13} /> {link ? 'Unpublish' : 'Publish'}</button>}
        </div>
      </header>
      {link && (
        <div className="docs-public-bar">
          <Globe size={13} /><span>Public, read-only. Secrets are hidden.</span>
          <code>{link}</code>
          <button type="button" className="link-button" onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}>{copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy link</>}</button>
          <a className="link-button" href={link} target="_blank" rel="noreferrer"><ExternalLink size={12} /> Open</a>
        </div>
      )}
      {error && <div className="runner-banner bad docs-error">{error}</div>}
      {!collections.length ? (
        <DocsStart canEdit onOpenCheck={onOpenCheck} />
      ) : !docs ? <p className="docs-loading">Loading…</p> : !hasRequests && !link ? (
        <DocsStart collectionName={docs.collection.name} canEdit={docs.can_edit} onAddRequest={() => onAddRequest?.(collectionId)} onOpenCheck={onOpenCheck} />
      ) : (
        <DocsView docs={docs} editable={docs.can_edit}
          onSaveDescription={async (id, text) => { await api.docs.save(collectionId, { descriptions: { [id]: text } }); await load() }}
          top={draft && (
            <div className="docs-draft">
              <div className="docs-draft-head">
                <strong><Sparkles size={13} /> Forge AI drafted {draft.descriptions.length} description{draft.descriptions.length === 1 ? '' : 's'}{draft.overview ? ' and an overview' : ''}</strong>
                <span>Edit or untick anything, then save. Nothing is changed until you do.</span>
              </div>
              {draft.overview && (
                <label className="docs-draft-item">
                  <input type="checkbox" checked={overviewDraft !== null} onChange={e => setOverviewDraft(e.target.checked ? draft.overview : null)} />
                  <div><b>Overview</b><textarea rows={6} value={overviewDraft ?? draft.overview} disabled={overviewDraft === null} onChange={e => setOverviewDraft(e.target.value)} /></div>
                </label>
              )}
              {draft.descriptions.map(d => (
                <label key={d.id} className="docs-draft-item">
                  <input type="checkbox" checked={d.id in picked} onChange={e => setPicked(p => { const n = { ...p }; if (e.target.checked) n[d.id] = d.description; else delete n[d.id]; return n })} />
                  <div><b>{d.name}</b><textarea rows={2} maxLength={255} value={picked[d.id] ?? d.description} disabled={!(d.id in picked)} onChange={e => setPicked(p => ({ ...p, [d.id]: e.target.value }))} /></div>
                </label>
              ))}
              <div className="docs-draft-foot">
                <button type="button" className="outline-button" onClick={() => setDraft(null)}>Discard</button>
                <button type="button" className="primary-button" disabled={busy || (!Object.keys(picked).length && overviewDraft === null)} onClick={() => void saveDraft()}>{busy ? 'Saving…' : `Save ${Object.keys(picked).length + (overviewDraft !== null && draft.overview ? 1 : 0)} change${Object.keys(picked).length + (overviewDraft !== null && draft.overview ? 1 : 0) === 1 ? '' : 's'}`}</button>
              </div>
            </div>
          )}
          overviewSlot={editingOverview !== null ? (
            <div className="docs-overview-edit">
              <textarea rows={10} value={editingOverview} onChange={e => setEditingOverview(e.target.value)} placeholder={'What the API is for, how to authenticate, and how to get started.\n\nMarkdown works: ## headings, **bold**, lists, `code`.'} autoFocus />
              <div><button type="button" className="outline-button" onClick={() => setEditingOverview(null)}>Cancel</button><button type="button" className="primary-button" disabled={busy} onClick={() => void saveOverview()}>{busy ? 'Saving…' : 'Save overview'}</button></div>
            </div>
          ) : docs.collection.overview ? (
            <div className="docs-markdown">
              <Markdown>{docs.collection.overview}</Markdown>
              {docs.can_edit && <button type="button" className="docs-add-desc" onClick={() => setEditingOverview(docs.collection.overview || '')}><Pencil size={12} /> Edit overview</button>}
            </div>
          ) : docs.can_edit ? (
            <button type="button" className="docs-add-desc big" onClick={() => setEditingOverview('')}><Pencil size={12} /> Add an overview: what the API is for and how to start</button>
          ) : null}
        />
      )}
    </main>
  )
}
