import { useEffect, useRef, useState, type ReactNode } from 'react'

/* Small working drawings for the right side of each page head. They are drawn
   (not screenshots) so the text stays sharp, and each shows the one thing its page is about:
   Product: one resource across GET, POST, PUT and DELETE; AI: ask, send, explain, fix;
   Security: secrets masked, changes held for approval, internal addresses blocked. */

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Steps through `durations` (ms per step) forever; holds while the tab is hidden or the panel is off screen.
 *  With reduced motion it stays on `still`. */
function useSteps(durations: number[], still: number) {
  const [step, setStep] = useState(reduced() ? still : 0)
  const ref = useRef<HTMLDivElement>(null)
  const visible = useRef(true)
  useEffect(() => {
    if (reduced()) return
    const el = ref.current
    const io = el && 'IntersectionObserver' in window ? new IntersectionObserver(([e]) => { visible.current = e.isIntersecting }) : null
    if (el && io) io.observe(el)
    let timer = 0
    const tick = (i: number) => {
      timer = window.setTimeout(() => {
        if (document.hidden || !visible.current) { tick(i); return }
        const next = (i + 1) % durations.length
        setStep(next)
        tick(next)
      }, durations[i])
    }
    tick(0)
    return () => { window.clearTimeout(timer); io?.disconnect() }
  }, [durations])
  return { step, ref }
}

function Frame({ title, label, children, live = true, frameRef, kind }: { title: string; label: string; children: ReactNode; live?: boolean; frameRef: React.RefObject<HTMLDivElement | null>; kind: string }) {
  return <div className={`head-demo head-demo-${kind}`} role="img" aria-label={label} ref={frameRef}>
    <div className="head-demo-top"><span className="window-dots">● ● ●</span><span>{title}</span>{live && <span className="head-demo-live">● Live</span>}</div>
    <div className="head-demo-body" aria-hidden="true">{children}</div>
  </div>
}

const M = ({ m }: { m: string }) => <b className={`hd-method hd-${m.toLowerCase()}`}>{m}</b>

// ------------------------------------------------------------------ Product: one resource, four methods

const METHOD_STEPS = [
  { m: 'GET', url: '/users/42', req: null, code: 200, text: 'OK', ms: 84, res: ['{', '  "id": 42,', '  "name": "Ada"', '}'] },
  { m: 'POST', url: '/users', req: ['{ "name": "Grace" }'], code: 201, text: 'Created', ms: 112, res: ['{', '  "id": 43,', '  "name": "Grace"', '}'] },
  { m: 'PUT', url: '/users/42', req: ['{ "name": "Ada Lovelace" }'], code: 200, text: 'OK', ms: 97, res: ['{', '  "id": 42,', '- "name": "Ada"', '+ "name": "Ada Lovelace"', '}'] },
  { m: 'DELETE', url: '/users/43', req: null, code: 204, text: 'No Content', ms: 61, res: [] as string[] },
]
// each method: typing the request (0), sending (1), response (2)
const METHOD_DURATIONS = METHOD_STEPS.flatMap(() => [900, 650, 2300])

export function MethodsDemo() {
  const { step, ref } = useSteps(METHOD_DURATIONS, 8)
  const s = METHOD_STEPS[Math.floor(step / 3)]
  const phase = step % 3
  return <Frame frameRef={ref} kind="methods" title="forge / users" label="One users resource sent as GET, POST, PUT and DELETE, each with its own status code; the PUT response shows the changed field">
    <div className="hd-tabs">{METHOD_STEPS.map(x => <span key={x.m} className={x.m === s.m ? 'on' : ''}><M m={x.m} /></span>)}</div>
    <div className="hd-line"><M m={s.m} /><code><em>{'{{base_url}}'}</em>{s.url}</code><span className={`hd-send ${phase === 1 ? 'busy' : ''}`}>{phase === 1 ? 'Sending…' : 'Send'}</span></div>
    <div className="hd-label">Body</div>
    <pre className="hd-code hd-req">{s.req ? s.req.join('\n') : <span className="hd-none">No body</span>}</pre>
    <div className="hd-label">Response {phase === 2 && <b className={`hd-status ${s.code < 300 ? 'ok' : 'bad'}`}>{s.code} {s.text} · {s.ms} ms</b>}</div>
    <pre key={step} className={`hd-code hd-res ${phase === 2 ? 'in' : ''}`}>{phase === 2
      ? (s.res.length ? s.res.map((l, i) => <span key={i} className={l.startsWith('-') ? 'del' : l.startsWith('+') ? 'add' : ''}>{l}{'\n'}</span>) : <span className="hd-none">Empty body: the user is gone.</span>)
      : <span className="hd-none">{phase === 1 ? 'waiting…' : ' '}</span>}</pre>
  </Frame>
}

// ------------------------------------------------------------------ AI: ask, send, explain, fix

const AI_DURATIONS = [1500, 1100, 1300, 2600, 1100, 2600]

export function AskDemo() {
  const { step, ref } = useSteps(AI_DURATIONS, 5)
  const fixed = step >= 5
  return <Frame frameRef={ref} kind="ask" title="forge / assistant" label="Someone asks why a request fails; the assistant sends it, gets 404, explains the cause and the fix, applies the fix and the request returns 200">
    <div className="hd-line"><M m="GET" /><code><em>{'{{base_url}}'}</em>{fixed ? <span className="hd-changed">/v2/users/42</span> : '/users/42'}</code>
      {step >= 2 && <b className={`hd-status ${fixed ? 'ok' : 'bad'}`}>{fixed ? '200 OK' : step === 4 ? '…' : '404 Not Found'}</b>}</div>
    <div className="hd-chat">
      <p className="hd-ask">Why does this fail?</p>
      {step >= 1 && <p className="hd-note">{step === 1 ? 'Sending the request with Production…' : 'Sent GET with Production · read the response'}</p>}
      {step >= 3 && <>
        <p className="hd-point bad"><b>Cause</b>/users was moved to /v2/users. The body says “route not found”.</p>
        <p className="hd-point fix"><b>Fix</b>Change the path to /v2/users/42.</p>
      </>}
      {step >= 3 && <div className="hd-actions"><span className={`hd-btn ${step === 4 ? 'pressed' : ''}`}>{step >= 4 ? (fixed ? 'Applied' : 'Applying…') : 'Apply fix and resend'}</span></div>}
      {fixed && <p className="hd-point ok"><b>Result</b>200 OK in 88 ms. 3 of 3 tests pass.</p>}
    </div>
  </Frame>
}

// ------------------------------------------------------------------ Security: mask, hold, block

const SEC_DURATIONS = [3000, 1600, 2400, 3000]

export function GuardDemo() {
  const { step, ref } = useSteps(SEC_DURATIONS, 3)
  const all = reduced()  // no motion: show the three checks at once
  return <Frame frameRef={ref} kind="guard" title="forge / safety" label="Three checks: a secret token is masked before the assistant sees it, a DELETE waits for your OK, and a request to an internal address is blocked">
    <div className={`hd-guard ${all || step === 0 ? 'on' : ''}`}>
      <div className="hd-label">1 · What you send</div>
      <pre className="hd-code">Authorization: Bearer <em>{'{{token}}'}</em></pre>
      <div className="hd-label">What the assistant sees</div>
      <pre className="hd-code">Authorization: Bearer <span className="hd-mask">••••••••</span> <i className="hd-tag">secret</i></pre>
    </div>
    <div className={`hd-guard ${all || step === 1 || step === 2 ? 'on' : ''}`}>
      <div className="hd-label">2 · The assistant wants to change data</div>
      <div className="hd-line"><M m="DELETE" /><code><em>{'{{base_url}}'}</em>/users/43</code>
        {step === 2 ? <b className="hd-status ok">You approved · 204</b> : <b className="hd-status wait">Waiting for your OK</b>}</div>
      <div className="hd-actions"><span className={`hd-btn ${step === 2 ? 'pressed' : ''}`}>Send</span><span className="hd-btn ghost">Cancel</span></div>
    </div>
    <div className={`hd-guard ${all || step === 3 ? 'on' : ''}`}>
      <div className="hd-label">3 · An internal address</div>
      <div className="hd-line"><M m="GET" /><code>http://169.254.169.254/latest/meta-data</code><b className="hd-status bad">Blocked</b></div>
    </div>
  </Frame>
}
