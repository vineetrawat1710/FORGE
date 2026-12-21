import { useState } from 'react'
import { Check, ChevronDown, ChevronRight, Sparkles } from 'lucide-react'
import type { WrittenTest, WriteTestsResult } from '../../types/api'

/** Asks the response panel to write tests (used by the AI Assistant's 'Write tests' card). */
export const WRITE_TESTS_EVENT = 'forge:write-tests'
export const requestWriteTests = () => window.dispatchEvent(new Event(WRITE_TESTS_EVENT))

/** pm.test blocks for the request's Scripts → Tests (same layout as the server's checks). */
export function testsToScript(tests: WrittenTest[]): string {
  return tests.map(t => `pm.test(${JSON.stringify(t.name)}, function () {\n${t.code.split('\n').map(line => '    ' + line).join('\n')}\n});`).join('\n\n')
}

type Props = {
  result: WriteTestsResult
  onAdd: (tests: WrittenTest[]) => void
  onDiscard: () => void
}

/** Tests the AI wrote, each already run against this response. The user picks which to keep. */
export function WrittenTests({ result, onAdd, onDiscard }: Props) {
  const [picked, setPicked] = useState<Set<number>>(() => new Set(result.tests.map((_, i) => i)))
  const [open, setOpen] = useState<number | null>(null)
  const chosen = result.tests.filter((_, i) => picked.has(i))
  const toggle = (i: number) => setPicked(prev => { const next = new Set(prev); next.has(i) ? next.delete(i) : next.add(i); return next })

  if (!result.tests.length) return <div className="response-empty written-none">
    <strong>No tests to suggest</strong>
    <span>The AI's ideas did not hold on this response{result.rejected.length ? ` (${result.rejected.length} dropped)` : ''}. Try again, or send a response with more in its body.</span>
    <button type="button" className="quiet-button" onClick={onDiscard}>Close</button>
  </div>

  return <div className="written-tests">
    <div className="written-head">
      <div>
        <strong><Sparkles size={13} /> {result.tests.length} test{result.tests.length === 1 ? '' : 's'} written</strong>
        <span>Each one already passed on this response.{result.rejected.length ? ` ${result.rejected.length} that did not were left out.` : ''}</span>
      </div>
      <div className="written-actions">
        <button type="button" className="quiet-button" onClick={onDiscard}>Discard</button>
        <button type="button" className="primary-button" disabled={!chosen.length} onClick={() => onAdd(chosen)}><Check size={14} /> Add {chosen.length} to this request</button>
      </div>
    </div>
    {result.tests.map((t, i) => <div key={i} className={`written-row ${picked.has(i) ? '' : 'off'}`}>
      <label><input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} /><span>{t.name}</span></label>
      <button type="button" className="written-code-toggle" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
        {open === i ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Code
      </button>
      {open === i && <pre>{t.code}</pre>}
    </div>)}
  </div>
}
