import { useCallback, useMemo, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { CollectionVariable } from '../../types/api'

const NAME_OK = /^[A-Za-z0-9_]+$/
const blankRow = (): CollectionVariable => ({ key: '', value: '', enabled: true })
const withBlank = (rows: CollectionVariable[]) => [...rows.map(r => ({ ...r })), blankRow()]

/** Editable name/value/enabled rows with one empty row to type into (collection variables, globals). */
export function useVariableRows(initial: CollectionVariable[] | undefined | null) {
  const [rows, setRows] = useState<CollectionVariable[]>(() => withBlank(initial || []))
  const filled = useMemo(() => rows.filter(r => r.key.trim() || r.value), [rows])
  const dupes = useMemo(() => new Set(filled.map(r => r.key.trim()).filter((k, i, all) => k && all.indexOf(k) !== i)), [filled])
  const problem = filled.some(r => !NAME_OK.test(r.key.trim()))
    ? 'Variable names can use letters, numbers and underscores only.'
    : dupes.size ? `"${[...dupes][0]}" is listed twice. Keep one.` : ''

  const update = useCallback((index: number, patch: Partial<CollectionVariable>) => setRows(prev => {
    const next = prev.map((r, i) => i === index ? { ...r, ...patch } : r)
    const last = next[next.length - 1]
    return last && (last.key || last.value) ? [...next, blankRow()] : next
  }), [])
  const remove = useCallback((index: number) => setRows(prev => { const next = prev.filter((_, i) => i !== index); return next.length ? next : [blankRow()] }), [])
  const add = useCallback(() => setRows(prev => [...prev, blankRow()]), [])
  const reset = useCallback((next: CollectionVariable[] | undefined | null) => setRows(withBlank(next || [])), [])
  const payload = () => filled.map(r => ({ key: r.key.trim(), value: r.value, enabled: r.enabled }))
  const isDirty = (saved: CollectionVariable[] | undefined | null) => JSON.stringify(payload()) !== JSON.stringify((saved || []).map(r => ({ key: r.key, value: r.value, enabled: r.enabled })))

  return { rows, filled, dupes, problem, update, remove, add, reset, payload, isDirty }
}

export type VariableRowsState = ReturnType<typeof useVariableRows>

export function VariablesTable({ state, onEdit, placeholder = 'Add a variable' }: { state: VariableRowsState; onEdit?: () => void; placeholder?: string }) {
  const { rows, dupes, update, remove, add } = state
  const edit = (fn: () => void) => { onEdit?.(); fn() }
  return <>
    <div className="cvar-table" role="table">
      <div className="cvar-row cvar-head" role="row"><span /><span>Name</span><span>Value</span><span /></div>
      {rows.map((row, i) => {
        const empty = !row.key && !row.value
        const bad = !empty && (!NAME_OK.test(row.key.trim()) || dupes.has(row.key.trim()))
        return <div className={`cvar-row ${row.enabled ? '' : 'off'}`} role="row" key={i}>
          <input type="checkbox" aria-label="Enabled" checked={row.enabled} disabled={empty} onChange={e => edit(() => update(i, { enabled: e.target.checked }))} />
          <input aria-label="Variable name" className={bad ? 'invalid' : ''} placeholder={empty ? placeholder : ''} value={row.key} spellCheck={false} onChange={e => edit(() => update(i, { key: e.target.value }))} />
          <input aria-label="Variable value" placeholder={empty ? 'Value' : ''} value={row.value} spellCheck={false} onChange={e => edit(() => update(i, { value: e.target.value }))} />
          {empty ? <span /> : <button type="button" className="icon-button" aria-label={`Delete ${row.key || 'variable'}`} onClick={() => edit(() => remove(i))}><Trash2 size={14} /></button>}
        </div>
      })}
    </div>
    <button type="button" className="editor-add-button" onClick={add}><Plus size={13} /> Add variable</button>
  </>
}
