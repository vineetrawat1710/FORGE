// The explorer's edits: tick a field (or an argument) and the query text changes to match. Works on the parsed
// query and prints it back, so what is ticked always follows the text the user typed too.
import {
  getNamedType, isEnumType, isInputObjectType, isInterfaceType, isListType, isNonNullType, isObjectType, isScalarType,
  parse, parseType, print, type DocumentNode, type FieldNode, type GraphQLField, type GraphQLInputType,
  type GraphQLObjectType, type GraphQLInterfaceType, type GraphQLSchema, type OperationDefinitionNode, type SelectionSetNode,
} from 'graphql'

export type RootKind = 'query' | 'mutation'
type Mutable<T> = { -readonly [K in keyof T]: T[K] extends ReadonlyArray<infer U> ? U[] : T[K] }
type Container = GraphQLObjectType | GraphQLInterfaceType

export function parseDoc(query: string): DocumentNode | null {
  if (!query.trim()) return { kind: 'Document', definitions: [] } as unknown as DocumentNode
  try { return JSON.parse(JSON.stringify(parse(query, { noLocation: true }))) } catch { return null }
}

export function operationsOf(query: string): Array<{ name: string; kind: string }> {
  const doc = parseDoc(query)
  if (!doc) return []
  return doc.definitions.filter((d): d is OperationDefinitionNode => d.kind === 'OperationDefinition')
    .map(d => ({ name: d.name?.value || '', kind: d.operation }))
}

function findOp(doc: DocumentNode, kind: RootKind, opName?: string): OperationDefinitionNode | null {
  const ops = doc.definitions.filter((d): d is OperationDefinitionNode => d.kind === 'OperationDefinition' && d.operation === kind)
  return ops.find(o => opName && o.name?.value === opName) || ops[0] || null
}

const rootOf = (schema: GraphQLSchema, kind: RootKind) => (kind === 'query' ? schema.getQueryType() : schema.getMutationType()) || null
const isContainer = (t: unknown): t is Container => isObjectType(t) || isInterfaceType(t)

/** What is ticked: "user.orders.id" paths, and the arguments each ticked field passes. */
export function selection(query: string, kind: RootKind, opName?: string) {
  const doc = parseDoc(query)
  const fields = new Set<string>(), args = new Map<string, Set<string>>()
  if (!doc) return { ok: false, fields, args }
  const op = findOp(doc, kind, opName)
  const walk = (set: SelectionSetNode | undefined, prefix: string) => {
    for (const s of set?.selections || []) {
      if (s.kind !== 'Field') continue
      const path = prefix ? `${prefix}.${s.name.value}` : s.name.value
      fields.add(path)
      args.set(path, new Set((s.arguments || []).map(a => a.name.value)))
      walk(s.selectionSet, path)
    }
  }
  if (op) walk(op.selectionSet, '')
  return { ok: true, fields, args }
}

/** A starting value for a variable of this type in the variables JSON. */
function placeholder(type: GraphQLInputType): unknown {
  const t = isNonNullType(type) ? type.ofType : type
  if (isListType(t)) return []
  if (isInputObjectType(t)) return {}
  if (isEnumType(t)) return t.getValues()[0]?.value ?? ''
  if (isScalarType(t)) return t.name === 'Int' || t.name === 'Float' ? 0 : t.name === 'Boolean' ? false : ''
  return ''
}

function variablesUsed(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach(n => variablesUsed(n, out))
  else if (node && typeof node === 'object') {
    const n = node as { kind?: string; name?: { value: string } }
    if (n.kind === 'Variable' && n.name) out.add(n.name.value)
    for (const [k, v] of Object.entries(node)) if (k !== 'variableDefinitions') variablesUsed(v, out)
  }
  return out
}

function readVars(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {}
  try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? v : null } catch { return null }
}

class Edit {
  doc: Mutable<DocumentNode>
  vars: Record<string, unknown> | null
  constructor(query: string, variables: string, private schema: GraphQLSchema, private kind: RootKind, private opName?: string) {
    this.doc = parseDoc(query) as Mutable<DocumentNode>
    this.vars = readVars(variables)
  }

  op(create: boolean): Mutable<OperationDefinitionNode> | null {
    let op = findOp(this.doc as DocumentNode, this.kind, this.opName) as Mutable<OperationDefinitionNode> | null
    if (!op && create) {
      op = { kind: 'OperationDefinition', operation: this.kind, name: { kind: 'Name', value: this.kind === 'query' ? 'MyQuery' : 'MyMutation' },
        variableDefinitions: [], directives: [], selectionSet: { kind: 'SelectionSet', selections: [] } } as unknown as Mutable<OperationDefinitionNode>
      this.doc.definitions.push(op as never)
    }
    return op
  }

  /** The field nodes along the path (creating them when `create`), with their schema fields. */
  walk(path: string[], create: boolean) {
    const op = this.op(create)
    if (!op) return null
    let type: Container | null = rootOf(this.schema, this.kind)
    let set = op.selectionSet as Mutable<SelectionSetNode>
    const chain: Array<{ node: Mutable<FieldNode>; set: Mutable<SelectionSetNode>; def: GraphQLField<unknown, unknown> }> = []
    for (const name of path) {
      const def: GraphQLField<unknown, unknown> | undefined = type?.getFields()[name]
      if (!def) return null
      let node = set.selections.find(s => s.kind === 'Field' && s.name.value === name && !s.alias) as Mutable<FieldNode> | undefined
      if (!node) {
        if (!create) return null
        node = { kind: 'Field', name: { kind: 'Name', value: name }, arguments: [], directives: [] } as unknown as Mutable<FieldNode>
        set.selections.push(node as never)
        for (const a of def.args) if (isNonNullType(a.type) && a.defaultValue === undefined) this.addArg(op, node, a.name, a.type)
      }
      chain.push({ node, set, def })
      const named: unknown = getNamedType(def.type)
      type = isContainer(named) ? named : null
      if (type && !node.selectionSet) node.selectionSet = { kind: 'SelectionSet', selections: [] } as never
      if (node.selectionSet) set = node.selectionSet as Mutable<SelectionSetNode>
    }
    return { op, chain, type }
  }

  addArg(op: Mutable<OperationDefinitionNode>, node: Mutable<FieldNode>, argName: string, type: GraphQLInputType) {
    const defs = (op.variableDefinitions || (op.variableDefinitions = [])) as Mutable<OperationDefinitionNode>['variableDefinitions'] & unknown[]
    const typeText = String(type)
    let name = argName, n = 2
    while (true) {
      const existing = (defs as Array<{ variable: { name: { value: string } }; type: unknown }>).find(d => d.variable.name.value === name)
      if (!existing) break
      if (print(existing.type as never) === typeText) break  // same name and type: share it
      name = `${argName}${n++}`
    }
    if (!(defs as Array<{ variable: { name: { value: string } } }>).some(d => d.variable.name.value === name)) {
      (defs as unknown[]).push({ kind: 'VariableDefinition', variable: { kind: 'Variable', name: { kind: 'Name', value: name } }, type: parseType(typeText, { noLocation: true }), directives: [] })
      if (this.vars && !(name in this.vars)) this.vars[name] = placeholder(type)
    }
    ;(node.arguments as unknown[]).push({ kind: 'Argument', name: { kind: 'Name', value: argName }, value: { kind: 'Variable', name: { kind: 'Name', value: name } } })
  }

  /** Drop variable definitions nothing uses any more (and their values). */
  tidy(op: Mutable<OperationDefinitionNode> | null) {
    if (!op) return
    const used = variablesUsed(op.selectionSet)
    const defs = (op.variableDefinitions || []) as unknown as Array<{ variable: { name: { value: string } } }>
    const gone = defs.filter(d => !used.has(d.variable.name.value)).map(d => d.variable.name.value)
    op.variableDefinitions = defs.filter(d => used.has(d.variable.name.value)) as never
    if (this.vars) for (const g of gone) if (!Object.values(this.doc.definitions).some(d => d.kind === 'OperationDefinition' && variablesUsed((d as OperationDefinitionNode).selectionSet).has(g))) delete this.vars[g]
  }

  out() {
    const query = this.doc.definitions.length ? print(this.doc as DocumentNode) : ''
    return { query, variables: this.vars === null ? null : Object.keys(this.vars).length ? JSON.stringify(this.vars, null, 2) : '' }
  }
}

/** A sensible field to select inside an object so the query stays valid: id, else the first plain field. */
function starterField(type: Container): string | null {
  const fields = Object.values(type.getFields())
  const plain = fields.filter(f => !f.args.some(a => isNonNullType(a.type)) && (isScalarType(getNamedType(f.type)) || isEnumType(getNamedType(f.type))))
  return (plain.find(f => f.name === 'id') || plain.find(f => /name|title/i.test(f.name)) || plain[0])?.name || null
}

export function toggleField(query: string, variables: string, schema: GraphQLSchema, kind: RootKind, opName: string | undefined, path: string[], on: boolean) {
  const e = new Edit(query, variables, schema, kind, opName)
  if (!e.doc) return null
  if (on) {
    const r = e.walk(path, true)
    if (!r) return null
    // an object needs at least one field inside it
    if (r.type && !(r.chain[r.chain.length - 1].node.selectionSet?.selections.length)) {
      const starter = starterField(r.type)
      if (starter) e.walk([...path, starter], true)
    }
    return e.out()
  }
  const r = e.walk(path, false)
  if (!r) return e.out()
  // remove the field, then any parent left empty
  for (let i = r.chain.length - 1; i >= 0; i--) {
    const { node, set } = r.chain[i]
    if (i === r.chain.length - 1 || !node.selectionSet?.selections.length) set.selections = set.selections.filter(s => s !== node) as never
    else break
  }
  if (!r.op.selectionSet.selections.length) e.doc.definitions = e.doc.definitions.filter(d => d !== (r.op as unknown)) as never
  e.tidy(r.op.selectionSet.selections.length ? r.op : null)
  if (!r.op.selectionSet.selections.length && e.vars) for (const d of (r.op.variableDefinitions || []) as unknown as Array<{ variable: { name: { value: string } } }>) delete e.vars[d.variable.name.value]
  return e.out()
}

export function toggleArg(query: string, variables: string, schema: GraphQLSchema, kind: RootKind, opName: string | undefined, path: string[], arg: string, on: boolean) {
  const e = new Edit(query, variables, schema, kind, opName)
  if (!e.doc) return null
  const r = e.walk(path, on)
  if (!r) return null
  const last = r.chain[r.chain.length - 1]
  const def = last.def.args.find(a => a.name === arg)
  if (!def) return null
  last.node.arguments = (last.node.arguments || []).filter(a => a.name.value !== arg) as never
  if (on) e.addArg(r.op, last.node, arg, def.type)
  e.tidy(r.op)
  return e.out()
}

export const typeLabel = (t: unknown) => String(t)
