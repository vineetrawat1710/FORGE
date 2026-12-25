// GraphQL schemas: fetched from the API (introspection) or loaded from a file, cached per URL for this session.
import {
  buildClientSchema, buildSchema, getNamedType, isInputObjectType, isInterfaceType, isObjectType,
  isScalarType, printSchema, printType, type GraphQLNamedType, type GraphQLSchema, type IntrospectionQuery,
} from 'graphql'

export { INTROSPECTION_QUERY } from './introspection'

export type SchemaState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; schema: GraphQLSchema; source: 'fetched' | 'file'; at: number; name?: string }
  | { status: 'error'; message: string; introspectionOff?: boolean }

const cache = new Map<string, Extract<SchemaState, { status: 'ready' }>>()
export const cached = (key: string) => cache.get(key) || null
export const remember = (key: string, state: Extract<SchemaState, { status: 'ready' }>) => { cache.set(key, state) }
export const forget = (key: string) => { cache.delete(key) }

/** The schema from an introspection answer: `{data: {__schema}}`, `{__schema}`, or GraphQL errors explained. */
export function schemaFromIntrospection(text: string): GraphQLSchema {
  let json: unknown
  try { json = JSON.parse(text) } catch { throw new Error('The server did not answer with JSON, so it may not be a GraphQL endpoint.') }
  const obj = json as { data?: IntrospectionQuery; __schema?: unknown; errors?: Array<{ message?: string }> }
  const data = (obj && typeof obj === 'object' && ('__schema' in obj ? obj : obj.data)) as IntrospectionQuery | undefined
  if (!data || !data.__schema) {
    const msg = obj?.errors?.map(e => e.message).filter(Boolean).join('; ')
    const off = !!msg && /introspection|__schema|not allowed|disabled/i.test(msg)
    const err = new Error(off ? 'Introspection is turned off on this server.' : msg ? `The server refused the schema query: ${msg}` : 'The answer has no schema in it.')
    ;(err as Error & { introspectionOff?: boolean }).introspectionOff = off || !msg
    throw err
  }
  return buildClientSchema(data)
}

/** A schema file: introspection JSON or SDL (.graphql / .graphqls). */
export function schemaFromFile(text: string): GraphQLSchema {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) return schemaFromIntrospection(trimmed)
  return buildSchema(trimmed)
}

export function schemaStats(schema: GraphQLSchema) {
  const types = Object.values(schema.getTypeMap()).filter(t => !t.name.startsWith('__'))
  return {
    types: types.length,
    queries: Object.keys(schema.getQueryType()?.getFields() || {}).length,
    mutations: Object.keys(schema.getMutationType()?.getFields() || {}).length,
  }
}

/** The schema as SDL for the AI: the root types first, then the types they reach, cut to a size the model can read. */
export function schemaForAI(schema: GraphQLSchema, prompt: string, limit = 45000): string {
  const full = printSchema(schema)
  if (full.length <= limit) return full
  const words = new Set(prompt.toLowerCase().match(/[a-z]{3,}/g) || [])
  const roots = [schema.getQueryType(), schema.getMutationType()].filter(Boolean) as GraphQLNamedType[]
  const order: GraphQLNamedType[] = []
  const seen = new Set<string>()
  const queue: Array<[GraphQLNamedType, number]> = roots.map(t => [t, 0])
  // types the prompt names go right after the roots
  for (const t of Object.values(schema.getTypeMap())) if (!t.name.startsWith('__') && words.has(t.name.toLowerCase().replace(/s$/, ''))) queue.push([t, 1])
  while (queue.length) {
    const [type, depth] = queue.shift()!
    if (seen.has(type.name) || type.name.startsWith('__') || isScalarType(type)) continue
    seen.add(type.name); order.push(type)
    if (depth >= 3) continue
    if (isObjectType(type) || isInterfaceType(type) || isInputObjectType(type)) {
      for (const f of Object.values(type.getFields())) {
        queue.push([getNamedType(f.type) as unknown as GraphQLNamedType, depth + 1])
        for (const a of ('args' in f ? f.args : [])) queue.push([getNamedType(a.type) as unknown as GraphQLNamedType, depth + 1])
      }
    }
  }
  let out = ''
  for (const t of order) {
    const block = printType(t) + '\n\n'
    if (out.length + block.length > limit) break
    out += block
  }
  return out
}
