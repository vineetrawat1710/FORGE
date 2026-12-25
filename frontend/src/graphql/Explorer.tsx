// Schema explorer: the API's queries and mutations as a tree. Ticking a field writes it into the query; ticking an
// argument adds it as a variable. The ticks follow the query text, so typing and ticking stay in step.
import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { getNamedType, isInterfaceType, isNonNullType, isObjectType, isUnionType, type GraphQLField, type GraphQLSchema } from 'graphql'
import { selection, type RootKind } from './queryEdit'

type Props = {
  schema: GraphQLSchema
  query: string
  opName?: string
  kind: RootKind
  onKind: (k: RootKind) => void
  onField: (path: string[], on: boolean) => void
  onArg: (path: string[], arg: string, on: boolean) => void
}

export default function Explorer({ schema, query, opName, kind, onKind, onField, onArg }: Props) {
  const [filter, setFilter] = useState('')
  const sel = useMemo(() => selection(query, kind, opName), [query, kind, opName])
  const root = kind === 'query' ? schema.getQueryType() : schema.getMutationType()
  const hasMutations = !!schema.getMutationType()
  const fields = Object.values(root?.getFields() || {}).filter(f => !filter || f.name.toLowerCase().includes(filter.toLowerCase()))
  return <div className="gq-explorer">
    <div className="gq-ex-head">
      <div className="gq-ex-tabs" role="tablist">
        <button role="tab" aria-selected={kind === 'query'} className={kind === 'query' ? 'on' : ''} onClick={() => onKind('query')}>Query</button>
        {hasMutations && <button role="tab" aria-selected={kind === 'mutation'} className={kind === 'mutation' ? 'on' : ''} onClick={() => onKind('mutation')}>Mutation</button>}
      </div>
      <input className="gq-ex-filter" value={filter} onChange={e => setFilter(e.target.value)} placeholder={`Filter ${Object.keys(root?.getFields() || {}).length} fields`} aria-label="Filter fields" />
    </div>
    {!sel.ok && <p className="gq-ex-note">Fix the query’s syntax to tick fields here.</p>}
    <ul className="gq-ex-tree" aria-disabled={!sel.ok}>
      {fields.map(f => <FieldRow key={f.name} field={f} path={[f.name]} sel={sel} disabled={!sel.ok} onField={onField} onArg={onArg} />)}
      {!fields.length && <li className="gq-ex-note">No fields match.</li>}
    </ul>
  </div>
}

function FieldRow({ field, path, sel, disabled, onField, onArg }: {
  field: GraphQLField<unknown, unknown>; path: string[]; sel: ReturnType<typeof selection>; disabled: boolean
  onField: Props['onField']; onArg: Props['onArg']
}) {
  const key = path.join('.')
  const checked = sel.fields.has(key)
  const [open, setOpen] = useState(false)
  const named = getNamedType(field.type)
  const container = isObjectType(named) || isInterfaceType(named)
  const expanded = container && (open || checked)
  const args = sel.args.get(key) || new Set<string>()
  return <li>
    <div className={`gq-ex-row${checked ? ' on' : ''}`} style={{ paddingLeft: 6 + (path.length - 1) * 16 }} title={field.description || undefined}>
      <span className="gq-ex-chev" onClick={() => container && setOpen(o => !o)}>{container ? (expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : null}</span>
      <label>
        <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onField(path, e.target.checked)} />
        <span className="gq-ex-name">{field.name}</span>
      </label>
      <span className="gq-ex-type">{String(field.type)}</span>
    </div>
    {checked && field.args.length > 0 && <div className="gq-ex-args" style={{ paddingLeft: 40 + (path.length - 1) * 16 }}>
      {field.args.map(a => {
        const required = isNonNullType(a.type) && a.defaultValue === undefined
        const on = args.has(a.name)
        return <button key={a.name} type="button" className={`gq-ex-arg${on ? ' on' : ''}`} disabled={disabled || (required && on)}
          title={`${a.name}: ${String(a.type)}${required ? ' (required)' : ''}${a.description ? ' · ' + a.description : ''}`}
          onClick={() => onArg(path, a.name, !on)}>{on ? '✓ ' : '+ '}{a.name}</button>
      })}
    </div>}
    {expanded && isUnionType(named) ? null : expanded && <ul>
      {Object.values((named as { getFields: () => Record<string, GraphQLField<unknown, unknown>> }).getFields()).map(f =>
        <FieldRow key={f.name} field={f} path={[...path, f.name]} sel={sel} disabled={disabled} onField={onField} onArg={onArg} />)}
    </ul>}
  </li>
}
