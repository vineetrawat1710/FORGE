// The GraphQL query box: a textarea over a highlighted copy of the text, with the schema's errors underlined and
// autocomplete for fields, arguments and types. Plain textarea underneath, so typing, undo and paste behave as usual.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getNamedType, isInterfaceType, isObjectType, isUnionType, type GraphQLSchema } from 'graphql'
import { getAutocompleteSuggestions, getDiagnostics, Position, type CompletionItem } from 'graphql-language-service'

export type QueryProblem = { line: number; col: number; endLine: number; endCol: number; message: string }

const KEYWORDS = new Set(['query', 'mutation', 'subscription', 'fragment', 'on', 'true', 'false', 'null'])
const TOKEN = /("""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"?)|(#[^\n]*)|(\$[_A-Za-z][_0-9A-Za-z]*)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(\.\.\.|[{}()[\]:=!@|&,])|([_A-Za-z][_0-9A-Za-z]*)|(\s+)|(.)/g

/** Highlighted HTML-free segments: [text, class] pairs, with error ranges marked. */
function segments(text: string, problems: QueryProblem[]): Array<[string, string]> {
  // offsets of each problem range
  const starts: number[] = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  const offset = (line: number, col: number) => (starts[Math.min(line, starts.length - 1)] ?? 0) + col
  const ranges = problems.map(p => {
    const a = offset(p.line, p.col)
    let b = offset(p.endLine, p.endCol)
    if (b <= a) { b = a; while (b < text.length && /[_0-9A-Za-z$]/.test(text[b])) b++; if (b === a) b = Math.min(text.length, a + 1) }
    return [a, b] as const
  })
  const inError = (i: number) => ranges.some(([a, b]) => i >= a && i < b)
  const out: Array<[string, string]> = []
  let prevWord = '', prevPunct = ''
  TOKEN.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TOKEN.exec(text))) {
    const [all, str, comment, variable, num, punct, word] = m
    let cls = ''
    if (str) cls = 'gq-str'
    else if (comment) cls = 'gq-comment'
    else if (variable) cls = 'gq-var'
    else if (num) cls = 'gq-num'
    else if (punct) cls = 'gq-punct'
    else if (word) cls = KEYWORDS.has(word) ? 'gq-kw' : (prevPunct === ':' || prevWord === 'on' || prevPunct === '[') && /^[A-Z]/.test(word) ? 'gq-type'
      : prevWord === 'query' || prevWord === 'mutation' || prevWord === 'subscription' || prevWord === 'fragment' ? 'gq-def' : 'gq-field'
    // split the token where error ranges begin or end
    let chunk = '', chunkErr = inError(m.index)
    for (let i = 0; i < all.length; i++) {
      const e = inError(m.index + i)
      if (e !== chunkErr && chunk) { out.push([chunk, cls + (chunkErr ? ' gq-err' : '')]); chunk = '' }
      chunkErr = e; chunk += all[i]
    }
    if (chunk) out.push([chunk, cls + (chunkErr ? ' gq-err' : '')])
    if (word) { prevWord = word; prevPunct = '' } else if (punct) { prevPunct = punct; prevWord = '' } else if (!/^\s+$/.test(all) && !comment) { prevWord = ''; prevPunct = '' }
  }
  return out
}

export function problemsOf(query: string, schema: GraphQLSchema | null): QueryProblem[] {
  if (!query.trim()) return []
  // {{env}} placeholders are filled in when sending: don't flag them
  const text = query.replace(/\{\{[^}]*\}\}/g, m => '0'.padEnd(m.length, ' '))
  try {
    return getDiagnostics(text, schema || undefined).filter(d => d.severity === 1 || d.severity === undefined).slice(0, 20).map(d => ({
      line: d.range.start.line, col: d.range.start.character, endLine: d.range.end.line, endCol: d.range.end.character,
      message: d.message.replace(/^Syntax Error: /, ''),
    }))
  } catch { return [] }
}

function caret(text: string, pos: number) {
  const before = text.slice(0, pos)
  const line = (before.match(/\n/g) || []).length
  return { line, col: pos - (before.lastIndexOf('\n') + 1) }
}

export default function QueryInput({ value, onChange, schema, problems, placeholder }: {
  value: string; onChange: (v: string) => void; schema: GraphQLSchema | null; problems: QueryProblem[]; placeholder?: string
}) {
  const area = useRef<HTMLTextAreaElement>(null)
  const pre = useRef<HTMLPreElement>(null)
  const gutter = useRef<HTMLDivElement>(null)
  const measure = useRef<HTMLSpanElement>(null)
  const [menu, setMenu] = useState<{ items: CompletionItem[]; index: number; start: number; end: number; x: number; y: number } | null>(null)
  const pendingCaret = useRef<number | null>(null)
  const parts = useMemo(() => segments(value, problems), [value, problems])
  const lines = value.split('\n').length

  useLayoutEffect(() => {
    if (pendingCaret.current !== null && area.current) {
      area.current.selectionStart = area.current.selectionEnd = pendingCaret.current
      pendingCaret.current = null
    }
  })

  const sync = () => {
    if (!area.current) return
    if (pre.current) { pre.current.scrollTop = area.current.scrollTop; pre.current.scrollLeft = area.current.scrollLeft }
    if (gutter.current) gutter.current.scrollTop = area.current.scrollTop
  }

  const suggest = (text: string, pos: number, force = false) => {
    if (!schema) { setMenu(null); return }
    const before = text.slice(0, pos)
    const word = /[_A-Za-z][_0-9A-Za-z]*$/.exec(before)?.[0] || ''
    if (!word && !force) { setMenu(null); return }
    // don't pop up inside strings or comments
    const lineText = before.slice(before.lastIndexOf('\n') + 1)
    if (lineText.includes('#') || (lineText.match(/"/g) || []).length % 2 === 1) { setMenu(null); return }
    const { line, col } = caret(text, pos)
    let items: CompletionItem[] = []
    try { items = getAutocompleteSuggestions(schema, text, new Position(line, col)) } catch { items = [] }
    const lower = word.toLowerCase()
    items = items.filter(i => !i.label.startsWith('__') && (!word || i.label.toLowerCase().startsWith(lower) || i.label.toLowerCase().includes(lower)))
      .sort((a, b) => Number(!a.label.toLowerCase().startsWith(lower)) - Number(!b.label.toLowerCase().startsWith(lower)))
      .slice(0, 40)
    if (!items.length || (items.length === 1 && items[0].label === word)) { setMenu(null); return }
    const ta = area.current!, cw = measure.current?.getBoundingClientRect().width || 7.2
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 19
    const pad = parseFloat(getComputedStyle(ta).paddingLeft) || 12
    const padTop = parseFloat(getComputedStyle(ta).paddingTop) || 10
    setMenu({ items, index: 0, start: pos - word.length, end: pos,
      x: Math.min(pad + (col - word.length) * cw - ta.scrollLeft, ta.clientWidth - 260), y: padTop + (line + 1) * lh - ta.scrollTop + 2 })
  }

  const accept = (item: CompletionItem) => {
    if (!menu) return
    let insert = item.label, caretAt = menu.start + insert.length
    const named = item.type ? getNamedType(item.type) : null
    const after = value.slice(menu.end)
    const isField = item.kind === 5 || item.kind === 2  // Field / Method
    if (isField && named && (isObjectType(named) || isInterfaceType(named) || isUnionType(named)) && !/^\s*[{(]/.test(after)) {
      const indent = (/^[ \t]*/.exec(value.slice(value.lastIndexOf('\n', menu.start - 1) + 1))?.[0]) || ''
      insert += ` {\n${indent}  \n${indent}}`
      caretAt = menu.start + item.label.length + 3 + indent.length + 2
    } else if (item.kind === 6 && !/^\s*:/.test(after)) {  // an argument
      insert += ': '
      caretAt = menu.start + insert.length
    }
    const next = value.slice(0, menu.start) + insert + after
    pendingCaret.current = caretAt
    setMenu(null)
    onChange(next)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget
    if (menu) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMenu({ ...menu, index: (menu.index + 1) % menu.items.length }); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMenu({ ...menu, index: (menu.index - 1 + menu.items.length) % menu.items.length }); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); accept(menu.items[menu.index]); return }
      if (e.key === 'Escape') { e.preventDefault(); setMenu(null); return }
    }
    if (e.key === ' ' && e.ctrlKey) { e.preventDefault(); suggest(value, ta.selectionStart, true); return }
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault()
      const s = ta.selectionStart
      pendingCaret.current = s + 2
      onChange(value.slice(0, s) + '  ' + value.slice(ta.selectionEnd))
      return
    }
    if (e.key === 'Enter') {
      // keep the indentation, and open a block after "{"
      const s = ta.selectionStart
      const lineStart = value.lastIndexOf('\n', s - 1) + 1
      const indent = /^[ \t]*/.exec(value.slice(lineStart))?.[0] || ''
      const opens = /[{(]\s*$/.test(value.slice(lineStart, s))
      const closes = /^\s*[})]/.test(value.slice(s))
      e.preventDefault()
      const insert = opens && closes ? `\n${indent}  \n${indent}` : `\n${indent}${opens ? '  ' : ''}`
      pendingCaret.current = s + 1 + indent.length + (opens ? 2 : 0)
      onChange(value.slice(0, s) + insert + value.slice(ta.selectionEnd))
      return
    }
    if (e.key === '{' || e.key === '(') {
      const s = ta.selectionStart
      if (s === ta.selectionEnd && /^(\s|$)/.test(value.slice(s, s + 1))) {
        e.preventDefault()
        pendingCaret.current = s + 1
        onChange(value.slice(0, s) + e.key + (e.key === '{' ? '}' : ')') + value.slice(s))
      }
    }
  }

  useEffect(() => { if (!schema) setMenu(null) }, [schema])

  return <div className="gq-editor">
    <div className="gq-gutter" ref={gutter} aria-hidden="true">{Array.from({ length: lines }, (_, i) => <span key={i} className={problems.some(p => p.line === i) ? 'bad' : ''}>{i + 1}</span>)}</div>
    <div className="gq-code">
      <pre ref={pre} className="gq-highlight" aria-hidden="true">{parts.map(([t, c], i) => <span key={i} className={c}>{t}</span>)}{'\n'}</pre>
      <textarea ref={area} aria-label="GraphQL query" value={value} spellCheck={false} placeholder={placeholder}
        onChange={e => { onChange(e.target.value); suggest(e.target.value, e.target.selectionStart) }}
        onKeyDown={onKeyDown} onScroll={sync} onBlur={() => setTimeout(() => setMenu(null), 150)}
        onClick={() => setMenu(null)} />
      <span ref={measure} className="gq-measure" aria-hidden="true">M</span>
      {menu && <ul className="gq-complete" role="listbox" style={{ left: Math.max(0, menu.x), top: menu.y }}>
        {menu.items.map((item, i) => <li key={item.label + i} role="option" aria-selected={i === menu.index} className={i === menu.index ? 'on' : ''}
          onMouseDown={e => { e.preventDefault(); accept(item) }} onMouseEnter={() => setMenu({ ...menu, index: i })}>
          <span className="gq-complete-label">{item.label}</span>
          {item.detail && <span className="gq-complete-type">{item.detail}</span>}
        </li>)}
        {menu.items[menu.index]?.documentation && <li className="gq-complete-doc" aria-hidden="true">{String(menu.items[menu.index].documentation).slice(0, 200)}</li>}
      </ul>}
    </div>
  </div>
}
