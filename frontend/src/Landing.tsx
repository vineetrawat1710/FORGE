import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowRight, Check, Code2, FileCheck2, FolderTree, Layers, Minus, Play, Sparkles, Terminal, Upload } from 'lucide-react'
import { Link, ProductVideo, SiteFooter, SiteNav, useReveal, type Route } from './site/chrome'

/** Counts taken from the product itself (methods, body modes, auth types and so on). Keep in step with the app. */
const FIGURES: [string, string][] = [
  ['7', 'HTTP methods'], ['7', 'body types'], ['6', 'auth types'], ['5', 'variable scopes'], ['3', 'import formats'], ['4', 'code snippet languages'],
]

/** [topic, Forge, Postman, Forge falls short]. Plain facts only: no claims about Postman we cannot back up. */
const COMPARISON: [string, string, string, boolean?][] = [
  ['Requests', 'GET to OPTIONS; JSON, text, XML, form, files, GraphQL and binary bodies', 'The same body types, plus custom methods'],
  ['Auth', 'Bearer, Basic, API key, OAuth 2.0, Digest, AWS Signature v4; collections pass it down', 'The same, plus OAuth 1.0, NTLM, Hawk and others'],
  ['OAuth 2.0 tokens', 'Client credentials and password grants', 'Also authorization code with PKCE, and implicit', true],
  ['Variables', 'Global, collection, environment, data file and local; secrets masked', 'The same scopes, plus a vault for secrets'],
  ['Scripts and tests', 'Pre-request and test scripts with pm.test, pm.expect, pm.environment and pm.globals', 'The full pm.* scripting API'],
  ['Runner', 'Run in order, repeat, drive with CSV or JSON data, stop on first failure', 'The same, plus Newman on the command line'],
  ['Responses', 'Saved examples, a cookie jar, history with replay', 'The same'],
  ['Code snippets', 'cURL, JavaScript fetch, Python requests, HTTPie', 'More than 20 languages and libraries', true],
  ['Import and export', 'Postman collections in and out, OpenAPI, cURL', 'Many more formats'],
  ['Where requests run', 'From the Forge server, so localhost and private networks are not reachable', 'The desktop app can call localhost', true],
]

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Waits `ms`, but holds while the tab is hidden so the loop never races ahead in the background. */
function sleep(ms: number, alive: () => boolean) {
  return new Promise<void>(resolve => {
    const tick = () => {
      if (!alive()) return resolve()
      if (document.hidden) { window.setTimeout(tick, 400); return }
      window.setTimeout(resolve, ms)
    }
    tick()
  })
}

// ------------------------------------------------------------------ headline

// All short enough for one line, so the headline never changes height while it types.
const PHRASES = ['understandable.', 'easy to debug.', 'tell you why.', 'test itself.']

function TypedLine() {
  const [text, setText] = useState(PHRASES[0])
  useEffect(() => {
    if (reducedMotion()) return
    let alive = true
    const isAlive = () => alive
    ;(async () => {
      let index = 0
      await sleep(2600, isAlive)
      while (alive) {
        const current = PHRASES[index]
        const next = PHRASES[(index + 1) % PHRASES.length]
        let shared = 0  // keep a shared start ("feel " -> "feel ...") instead of deleting it
        while (shared < current.length && current[shared] === next[shared]) shared++
        for (let n = current.length; n > shared && alive; n--) { setText(current.slice(0, n - 1)); await sleep(28, isAlive) }
        await sleep(260, isAlive)
        for (let n = shared + 1; n <= next.length && alive; n++) { setText(next.slice(0, n)); await sleep(62, isAlive) }
        index = (index + 1) % PHRASES.length
        await sleep(2400, isAlive)
      }
    })()
    return () => { alive = false }
  }, [])
  return <em className="typed-line" aria-hidden="true">{text}<span className="typed-caret" /></em>
}

// ------------------------------------------------------------------ hero demo

type Point = { kind: 'cause' | 'fix' | 'data' | 'tests'; text: string }
type Demo = {
  url: string
  sending: boolean
  status: { code: number; text: string; ms: number } | null
  body: string
  prompt: string
  thinking: boolean
  points: Point[]
  cursor: 'rest' | 'url' | 'send' | 'ai'
  clicks: number  // bumps on every click, restarting the ripple animation
}

const START: Demo = { url: '', sending: false, status: null, body: '', prompt: '', thinking: false, points: [], cursor: 'rest', clicks: 0 }
const BODY_404 = '{\n  "error": "User not found",\n  "id": 42\n}'
const BODY_200 = '{\n  "id": 7,\n  "name": "Grace Hopper",\n  "email": "grace@example.com"\n}'
const FINAL: Demo = {
  url: 'api.example.com/users/42', sending: false, status: { code: 404, text: 'Not Found', ms: 212 }, body: BODY_404,
  prompt: 'Why did this fail?', thinking: false, cursor: 'rest', clicks: 0,
  points: [{ kind: 'cause', text: 'No user with id 42 exists on this API.' }, { kind: 'fix', text: 'Use an id from GET /users, for example 7.' }],
}

function useHeroDemo(): Demo {
  const [demo, setDemo] = useState<Demo>(reducedMotion() ? FINAL : START)
  useEffect(() => {
    if (reducedMotion()) return
    let alive = true
    const isAlive = () => alive
    const set = (patch: Partial<Demo>) => alive && setDemo(prev => ({ ...prev, ...patch }))
    const type = async (key: 'url' | 'prompt', from: string, to: string, speed: number) => {
      for (let n = from.length + 1; n <= to.length && alive; n++) { set({ [key]: to.slice(0, n) }); await sleep(speed, isAlive) }
    }
    let clicks = 0
    const moveTo = async (cursor: Demo['cursor']) => { set({ cursor }); await sleep(700, isAlive) }
    const click = async () => { clicks += 1; set({ clicks }); await sleep(260, isAlive) }
    const say = async (points: Point[]) => {
      set({ thinking: true }); await sleep(950, isAlive); set({ thinking: false })
      for (let i = 1; i <= points.length && alive; i++) { set({ points: points.slice(0, i) }); await sleep(520, isAlive) }
    }
    ;(async () => {
      await sleep(900, isAlive)
      while (alive) {
        setDemo({ ...START, clicks })
        await sleep(500, isAlive)
        await moveTo('url'); await click()
        await type('url', '', 'api.example.com/users/42', 48)
        await sleep(250, isAlive)
        await moveTo('send'); await click()
        set({ sending: true }); await sleep(750, isAlive)
        set({ sending: false, status: { code: 404, text: 'Not Found', ms: 212 }, body: BODY_404 })
        await sleep(500, isAlive)
        await moveTo('ai'); await click()
        await type('prompt', '', 'Why did this fail?', 45)
        await sleep(300, isAlive)
        await say(FINAL.points)
        await sleep(2200, isAlive)

        // apply the fix: backspace the id, type the new one, send again
        await moveTo('url'); await click()
        for (const url of ['api.example.com/users/4', 'api.example.com/users/']) { set({ url }); await sleep(110, isAlive) }
        await type('url', 'api.example.com/users/', 'api.example.com/users/7', 90)
        await sleep(200, isAlive)
        await moveTo('send'); await click()
        set({ sending: true, points: [], prompt: '' }); await sleep(650, isAlive)
        set({ sending: false, status: { code: 200, text: 'OK', ms: 184 }, body: BODY_200 })
        await sleep(400, isAlive)
        await moveTo('ai'); await click()
        await type('prompt', '', 'Write tests for this', 45)
        await sleep(300, isAlive)
        await say([{ kind: 'data', text: 'User 7 found: Grace Hopper.' }, { kind: 'tests', text: '3 tests written and run: 3 passed.' }])
        await moveTo('rest')
        await sleep(2900, isAlive)
      }
    })()
    return () => { alive = false }
  }, [])
  return demo
}

/** Pointer that glides to the element being used and shows a ripple on each click. */
function DemoCursor({ container, targets, target, clicks }: {
  container: RefObject<HTMLDivElement | null>
  targets: Record<Demo['cursor'], RefObject<HTMLElement | null>>
  target: Demo['cursor']
  clicks: number
}) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const place = useCallback(() => {
    const box = container.current?.getBoundingClientRect()
    const el = targets[target].current?.getBoundingClientRect()
    if (!box || !el || !el.width) return  // hidden target (e.g. the AI column on phones): stay put
    // aim a little inside the element: the URL field near its text, buttons at their centre
    const x = target === 'url' ? el.left + Math.min(el.width * .55, 190) : el.left + el.width * (target === 'rest' ? .7 : .5)
    const y = el.top + el.height * (target === 'rest' ? .35 : .55)
    setPos({ x: x - box.left, y: y - box.top })
  }, [container, targets, target])
  useLayoutEffect(() => { place() }, [place])
  useEffect(() => { window.addEventListener('resize', place); return () => window.removeEventListener('resize', place) }, [place])
  if (!pos) return null
  return (
    <span className="demo-cursor" style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }} aria-hidden="true">
      {clicks > 0 && <i key={clicks} className="demo-ripple" />}
      <svg width="16" height="20" viewBox="0 0 16 20"><path d="M1 1v15.5l4.2-3.9 2.7 6.1 2.6-1.1-2.7-6h5.6L1 1z" /></svg>
    </span>
  )
}

const POINT_LABEL: Record<Point['kind'], string> = { cause: 'Cause', fix: 'Fix', data: 'Data', tests: 'Tests' }

function HeroPreview() {
  const demo = useHeroDemo()
  const ok = demo.status && demo.status.code < 400
  const body = useRef<HTMLDivElement>(null)
  const urlRef = useRef<HTMLSpanElement>(null)
  const sendRef = useRef<HTMLButtonElement>(null)
  const aiRef = useRef<HTMLDivElement>(null)
  const restRef = useRef<HTMLDivElement>(null)
  const targets = useRef({ url: urlRef, send: sendRef, ai: aiRef, rest: restRef }).current
  const pressed = demo.sending || (demo.cursor === 'send' && demo.clicks > 0)
  return (
    <div className="hero-preview" aria-label="Forge workspace preview: a request fails with 404, the assistant explains the cause and the fix, the request is corrected and its tests pass">
      <div className="preview-top"><span className="window-dots">● ● ●</span><span>forge / workspace</span><span className="preview-live">● Live</span></div>
      <div className="preview-body" aria-hidden="true" ref={body}>
        {!reducedMotion() && <DemoCursor container={body} targets={targets} target={demo.cursor} clicks={demo.clicks} />}
        <div className="preview-rail"><b>F</b><span>▱</span><span>◇</span><span>◷</span><span>✦</span></div>
        <div className="preview-main">
          <div className="preview-tab">Get user <span>×</span></div>
          <div className="preview-request">
            <strong>GET</strong>
            <span className="demo-url" ref={urlRef}>{demo.url}{!demo.status && !demo.sending && <i className="demo-caret" />}</span>
            <button ref={sendRef} className={pressed && demo.sending ? 'demo-pressed' : ''}>{demo.sending ? 'Sending…' : 'Send'}</button>
          </div>
          <div className="preview-tabs"><span className="selected">Params</span><span>Authorization</span><span>Headers <i>2</i></span><span>Scripts</span></div>
          <div className="preview-lines"><div><span>□</span><label>include</label><code>profile</code></div><div><span>□</span><label>fields</label><code>id,name,email</code></div></div>
          <div className="preview-response" ref={restRef}>
            <small>RESPONSE {demo.status
              ? <b className={ok ? 'demo-ok' : 'demo-bad'}>{demo.status.code} {demo.status.text} · {demo.status.ms} ms</b>
              : <b className="demo-idle">{demo.sending ? 'waiting…' : 'ready to send'}</b>}</small>
            <pre className={demo.status ? 'demo-in' : ''}>{demo.body || ' '}</pre>
          </div>
        </div>
        <div className="preview-ai">
          <small>FORGE AI</small>
          <strong><Sparkles size={13} /> Assistant</strong>
          <div className="demo-ask" ref={aiRef}>
          {demo.prompt && <p className="demo-prompt">{demo.prompt}</p>}
          {demo.thinking && <p className="demo-thinking">Reading the response<span>…</span></p>}
          {demo.points.map((point, i) => (
            <p key={`${point.kind}-${i}`} className={`demo-point k-${point.kind}`}><b>{POINT_LABEL[point.kind]}</b>{point.text}</p>
          ))}
          {!demo.prompt && !demo.points.length && <p className="demo-hint">Ask about this request</p>}
          </div>
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ page

type LandingProps = { onDevelop: () => void; onLogin: () => void; onSignup: () => void }

const CLIPS = [
  { name: 'ai', tab: 'Explain an error', text: 'A request returns 404. One click on “Explain this error” and the assistant answers from the real response: cause, fix and next step.' },
  { name: 'tests', tab: 'Write and run tests', text: 'Add checks from the snippets or write your own with pm.test. Send, and each one shows pass or fail next to the response.' },
  { name: 'runner', tab: 'Run a collection', text: 'Pick a collection, set two iterations and run. Each request and its tests come back as they finish.' },
] as const

/** The three recordings, Postman-style: a tab list on the left that advances as each clip ends. */
function Showcase() {
  const [active, setActive] = useState(0)
  const [progress, setProgress] = useState(0)
  const pick = (i: number) => { setActive(i); setProgress(0) }
  return <div className="showcase">
    <div className="showcase-tabs" role="tablist">
      {CLIPS.map((clip, i) => (
        <button key={clip.name} role="tab" aria-selected={i === active} className={i === active ? 'active' : ''} onClick={() => pick(i)}>
          <strong>{clip.tab}</strong>
          <span>{clip.text}</span>
          <i className="showcase-progress" style={{ transform: `scaleX(${i === active ? progress : 0})` }} />
        </button>
      ))}
    </div>
    <ProductVideo name={CLIPS[active].name} label={`forge / ${CLIPS[active].name === 'ai' ? 'request' : CLIPS[active].name}`} loop={false} onProgress={setProgress} onEnded={() => pick((active + 1) % CLIPS.length)} />
  </div>
}

export function Landing({ onDevelop, onLogin, onSignup }: LandingProps) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => { if (localStorage.getItem('api_studio_access_token')) onDevelop() }, [onDevelop])
  useReveal(root, '/')
  useEffect(() => { if (location.hash) window.setTimeout(() => document.getElementById(location.hash.slice(1))?.scrollIntoView(), 60) }, [])

  return <div className="landing" ref={root}>
    <SiteNav route="/" onLogin={onLogin} onSignup={onSignup} />

    <main>
      <section className="hero">
        <div className="hero-copy">
          <div className="status-line"><span></span>An API client with an assistant that sends the request</div>
          <h1 aria-label="Make every API request understandable.">Make every API request<br /><TypedLine /></h1>
          <p>Build, send and test requests the way you do in Postman. When something breaks, ask Forge: it sends the real request, reads what came back, and tells you the cause and the fix in a few short points.</p>
          <div className="hero-actions">
            <button className="primary-button" onClick={onSignup}>Start building free <ArrowRight size={15} /></button>
            <button className="quiet-button hero-secondary" onClick={onLogin}>Log in to your workspace <span>↗</span></button>
          </div>
          <div className="hero-note"><Check size={14} /> No credit card <span>·</span> Imports Postman, OpenAPI and cURL <span>·</span> Postman test scripts run as-is</div>
        </div>
        <HeroPreview />
      </section>

      <section className="proof-row"><span className="method-get">Sends real requests</span><span className="method-post">Explains every status</span><span className="method-put">Runs your tests</span><span className="method-delete">Asks before changes</span></section>

      <section className="section-intro reveal" data-reveal id="product">
        <span className="eyebrow">What is in the workspace</span>
        <h2>Everything you need between<br /><span className="accent-word">an idea</span> and a reliable request.</h2>
        <p>The parts you already use in Postman, in one place. The assistant can read and use every one of them.</p>
      </section>
      <section className="feature-grid feature-grid-6 reveal" data-reveal>
        <article><span className="feature-icon"><Terminal size={17} /></span><h3>Request builder</h3><p>7 methods; JSON, text, XML, form, file, GraphQL and binary bodies; 6 auth types including OAuth 2.0 and AWS Signature v4. Open several requests in tabs.</p><Link to="/features#builder">The builder <ArrowRight size={14} /></Link></article>
        <article><span className="feature-index">02</span><span className="feature-icon"><Layers size={17} /></span><h3>Environments and variables</h3><p>Write <code>{'{{base_url}}'}</code> once and switch between local, staging and production. Global, collection and environment scopes; secret values stay masked.</p><Link to="/features#environments">Environments <ArrowRight size={14} /></Link></article>
        <article><span className="feature-index">03</span><span className="feature-icon"><FolderTree size={17} /></span><h3>Collections and history</h3><p>Group requests into collections. Every run is kept with its full response, so you can open, compare or replay it later.</p><Link to="/features#history">Collections and history <ArrowRight size={14} /></Link></article>
        <article><span className="feature-index">04</span><span className="feature-icon"><FileCheck2 size={17} /></span><h3>Tests and scripts</h3><p>Pre-request and test scripts with <code>pm.test</code>, <code>pm.expect</code> and <code>pm.environment</code>. Results show as pass or fail next to the response.</p><Link to="/features#tests">Testing in Forge <ArrowRight size={14} /></Link></article>
        <article><span className="feature-index">05</span><span className="feature-icon"><Play size={17} /></span><h3>Collection runner</h3><p>Run a whole collection in order, repeat it, or drive it with a CSV or JSON data file. Stop on the first failure if you want.</p><Link to="/features#runner">How runs work <ArrowRight size={14} /></Link></article>
        <article><span className="feature-index">06</span><span className="feature-icon"><Sparkles size={17} /></span><h3>Assistant in context</h3><p>It sees the request you are editing, your environment and your history, and answers about your actual API, not a generic one.</p><Link to="/ai">What it can do <ArrowRight size={14} /></Link></article>
      </section>

      <section className="showcase-section green-band reveal" data-reveal id="see-it">
        <div className="section-intro"><span className="eyebrow">See it work</span><h2>Recorded in Forge, not mocked up.</h2><p>Three short clips of the real app.</p></div>
        <Showcase />
      </section>

      <section className="workflow-section reveal" data-reveal id="ai">
        <div>
          <span className="eyebrow">The assistant</span>
          <h2>Ask in plain words.<br />It sends the request.</h2>
          <p>Paste a URL and ask what you want to know. Forge runs the request from the app with your environment and auth, then answers from the real response, not a guess.</p>
          <Link to="/ai" className="outline-button">How the assistant works <ArrowRight size={14} /></Link>
        </div>
        <ol>
          <li><b>01</b><div><strong>Ask</strong><span>“Get user 42 and tell me why it fails.”</span></div></li>
          <li><b>02</b><div><strong>It sends</strong><span>The real request goes out with your variables. POST, PUT, PATCH and DELETE wait for your OK.</span></div></li>
          <li><b>03</b><div><strong>It explains</strong><span>Cause, fix and next step as short points, colored by the status code. One click applies the fix and resends.</span></div></li>
        </ol>
      </section>

      <section className="compare-section vs-postman reveal" data-reveal id="vs-postman">
        <div className="compare-heading">
          <span className="eyebrow">Forge and Postman</span>
          <h2>What is the same.<br />What is different.</h2>
          <p>Forge covers the everyday parts of Postman and builds an assistant into every request. It is newer and smaller, so here is the plain comparison.</p>
        </div>
        <dl className="compare-figures" aria-label="Forge in numbers">
          {FIGURES.map(([n, label]) => <div key={label}><dt>{n}</dt><dd>{label}</dd></div>)}
        </dl>
        <div className="comparison" role="table" aria-label="Forge compared with Postman">
          <div className="comparison-head" role="row"><span role="columnheader"></span><strong role="columnheader">Forge</strong><span role="columnheader">Postman</span></div>
          {COMPARISON.map(([topic, forge, postman, gap]) => <div key={topic} role="row">
            <span role="rowheader">{topic}</span>
            <b role="cell" className={gap ? 'gap' : undefined}>{gap ? <Minus size={15} /> : <Check size={15} />} {forge}</b>
            <span role="cell">{postman}</span>
          </div>)}
        </div>
        <div className="vs-split">
          <div>
            <h3>Where Forge is different</h3>
            <ul>
              <li><strong>The assistant sends the request.</strong> It runs the request in the open tab with your environment and auth, then answers from the real response: cause, fix and next step, in a few short points.</li>
              <li><strong>Fixes in one click.</strong> Apply its suggested change and the request is sent again. POST, PUT, PATCH and DELETE always wait for your OK.</li>
              <li><strong>Secrets stay out of the AI.</strong> Variables marked secret are masked before anything reaches the assistant, even when they come back in a response.</li>
            </ul>
          </div>
          <div>
            <h3>Not in Forge yet</h3>
            <p>Mock servers, monitors, published API docs, team workspaces, WebSocket and gRPC requests, and a command-line runner. If you depend on these today, Postman still has them.</p>
          </div>
        </div>
      </section>

      <section className="import-section green-band reveal" data-reveal id="import">
        <div><span className="eyebrow">Bring your work with you</span><h2>Start where your API already is.</h2></div>
        <div className="import-options">
          <div><Upload size={17} /><strong>Import a Postman collection</strong><span>Folders, requests and scripts come across. Export back any time.</span></div>
          <div><Code2 size={17} /><strong>Open an OpenAPI document</strong><span>Every operation becomes a request in a new collection.</span></div>
          <div><Terminal size={17} /><strong>Paste a cURL command</strong><span>Method, headers and body are filled in for you.</span></div>
        </div>
      </section>

      <section className="plans-section reveal" data-reveal id="pricing">
        <div><span className="eyebrow">Pricing</span><h2>Useful on day one.<br />Free while we build.</h2><p>Everything listed here is in the app today. Create an account and start with your first request.</p></div>
        <div className="plan">
          <div><span className="plan-label">Early access</span><h3>Free</h3><p>The full workspace, with a daily allowance for the assistant.</p></div>
          <ul>
            <li><Check size={15} /> Requests, collections, environments and history</li>
            <li><Check size={15} /> Tests, scripts and the collection runner</li>
            <li><Check size={15} /> Assistant that sends, explains and writes tests</li>
            <li><Check size={15} /> Import and export: Postman, OpenAPI, cURL</li>
            <li><Check size={15} /> Cookies, saved examples and code snippets</li>
          </ul>
          <button className="primary-button" onClick={onSignup}>Create your workspace <ArrowRight size={15} /></button>
        </div>
      </section>

      <section className="capability-band security-teaser reveal" data-reveal id="security">
        <div><span className="eyebrow">Security</span><h2>Careful with your data and your servers.</h2><Link to="/security" className="outline-button">Read how <ArrowRight size={14} /></Link></div>
        <div className="capability-copy">
          <p><strong>Nothing changes without you</strong><br />Changes to data wait for your OK.</p>
          <p><strong>Secrets stay masked</strong><br />Hidden from the assistant, even in responses.</p>
          <p><strong>Sandboxed</strong><br />Scripts are isolated; internal addresses are blocked.</p>
        </div>
      </section>

      <section className="final-cta"><span className="eyebrow">Your next request starts here</span><h2>Make the work clearer.</h2><button className="primary-button" onClick={onSignup}>Create your workspace <ArrowRight size={15} /></button></section>
    </main>

    <SiteFooter />
  </div>
}

// ------------------------------------------------------------------ privacy & terms (the sign-up form links here)

export function LegalPage({ kind, onLogin, onSignup }: { kind: 'privacy' | 'terms'; onLogin: () => void; onSignup: () => void }) {
  useEffect(() => { window.scrollTo(0, 0) }, [kind])
  return <div className="landing legal-page">
    <SiteNav route={`/${kind}` as Route} onLogin={onLogin} onSignup={onSignup} />
    <main className="legal">
      {kind === 'privacy' ? <>
        <span className="eyebrow">Privacy</span>
        <h1>What Forge stores and why</h1>
        <p className="legal-updated">Last updated 20 December 2026</p>
        <h2>Your account</h2>
        <p>We store your email address and username. Your password is stored only as a bcrypt hash; nobody can read it back.</p>
        <h2>Your work</h2>
        <p>Requests, collections, environments, scripts and the history of requests you send are stored so you can come back to them. History includes the responses you received. You can delete history items, environments, requests and collections at any time.</p>
        <h2>The assistant</h2>
        <p>When you ask the assistant something, your message and the relevant request and response details are sent to our AI provider (Groq) to produce the answer. Tokens, passwords and variables marked secret are masked before anything is sent. Conversations on the AI page are saved to your account until you delete them.</p>
        <h2>Requests you send</h2>
        <p>Requests are sent from our server to the address you enter. The receiving server sees our server's address, not yours.</p>
        <h2>What we do not do</h2>
        <p>We do not sell your data, show ads, or use your requests to train AI models.</p>
        <h2>Contact</h2>
        <p>To ask about or delete your data, contact the people who run this Forge instance.</p>
      </> : <>
        <span className="eyebrow">Terms</span>
        <h1>Terms of use</h1>
        <p className="legal-updated">Last updated 20 December 2026</p>
        <h2>Using Forge</h2>
        <p>Forge is provided as early access, free of charge and as is. Features may change, and the service may be unavailable at times.</p>
        <h2>Your responsibility</h2>
        <p>Only send requests to systems you own or are allowed to test. Do not use Forge to attack, overload or probe other people's services, or to get around access controls. We may suspend accounts that do.</p>
        <h2>Limits</h2>
        <p>Usage limits apply to sign-in attempts, sent requests, collection runs and the assistant, to keep the service available for everyone.</p>
        <h2>The assistant</h2>
        <p>The assistant's answers can be wrong. Check its suggestions before you rely on them, especially before confirming requests that change data.</p>
        <h2>Your content</h2>
        <p>You keep ownership of the requests, collections and data you put in Forge.</p>
      </>}
    </main>
    <SiteFooter />
  </div>
}
