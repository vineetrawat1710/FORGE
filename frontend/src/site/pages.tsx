import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowRight, Check, Code2, Terminal, Upload } from 'lucide-react'
import { Link, ProductVideo, Shot, SiteFooter, SiteNav, useReveal, type Route } from './chrome'
import { AskDemo, GuardDemo, MethodsDemo } from './HeadDemos'

type PageProps = { onLogin: () => void; onSignup: () => void }

function Page({ route, onLogin, onSignup, children }: PageProps & { route: Route; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  useReveal(root, route)
  useEffect(() => {
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [route])
  return <div className="landing site-page" ref={root}>
    <SiteNav route={route} onLogin={onLogin} onSignup={onSignup} />
    <main>
      {children}
      <section className="final-cta"><span className="eyebrow">Your next request starts here</span><h2>Make the work clearer.</h2><button className="primary-button" onClick={onSignup}>Create your workspace <ArrowRight size={15} /></button></section>
    </main>
    <SiteFooter />
  </div>
}

/** Page head: copy on the left, a working drawing on the right. */
function PageHead({ eyebrow, title, children, demo }: { eyebrow: string; title: ReactNode; children: ReactNode; demo: ReactNode }) {
  return <section className="page-head page-head-split">
    <div className="page-head-copy"><span className="eyebrow">{eyebrow}</span><h1>{title}</h1>{children}</div>
    <div className="page-head-demo">{demo}</div>
  </section>
}

/** "On this page" contents: numbered rows, not pills. */
function PageIndex({ items }: { items: { href: string; label: string; hint?: string }[] }) {
  return <nav className="page-toc" aria-label="On this page">
    <span className="page-toc-title">On this page</span>
    <ol>{items.map((item, i) => <li key={item.href}><a href={item.href}>
      <span className="page-toc-num">{String(i + 1).padStart(2, '0')}</span>
      <span className="page-toc-text"><strong>{item.label}</strong>{item.hint && <small>{item.hint}</small>}</span>
      <ArrowRight size={14} aria-hidden="true" />
    </a></li>)}</ol>
  </nav>
}

function Row({ id, eyebrow, title, children, media, flip, green }: {
  id: string; eyebrow: string; title: ReactNode; children: ReactNode; media: ReactNode; flip?: boolean; green?: boolean
}) {
  return <section id={id} className={`feature-row reveal ${flip ? 'flip' : ''} ${green ? 'green-band' : ''}`} data-reveal>
    <div className="feature-row-copy"><span className="eyebrow">{eyebrow}</span><h2>{title}</h2>{children}</div>
    <div className="feature-row-media">{media}</div>
  </section>
}

function Ticks({ items }: { items: ReactNode[] }) {
  return <ul className="tick-list">{items.map((item, i) => <li key={i}><Check size={15} /><span>{item}</span></li>)}</ul>
}

// ------------------------------------------------------------------ /features

export function FeaturesPage(props: PageProps) {
  return <Page route="/features" {...props}>
    <PageHead eyebrow="Product" title={<>The whole workspace,<br /><span className="accent-word">piece by piece.</span></>} demo={<MethodsDemo />}>
      <p>Everything below is in the app today. The screenshots and recordings are taken from Forge itself.</p>
      <PageIndex items={[
        { href: '#builder', label: 'Requests', hint: 'Methods, bodies, auth' },
        { href: '#environments', label: 'Environments', hint: 'Variables and secrets' },
        { href: '#history', label: 'Collections and history', hint: 'Save, replay, compare' },
        { href: '#tests', label: 'Tests and scripts', hint: 'pm.test and pm.expect' },
        { href: '#runner', label: 'Runner', hint: 'Whole collections, data files' },
        { href: '#import', label: 'Import', hint: 'Postman, OpenAPI, cURL' },
      ]} />
    </PageHead>

    <Row id="builder" eyebrow="Request builder" title="Build any request, keep it in a tab." media={<Shot name="builder" alt="A saved POST request with a JSON body and a 201 Created response" />}>
      <p>Pick a method, write the URL with <code>{'{{variables}}'}</code>, and send. The response opens below with its status, time and size.</p>
      <Ticks items={[
        'GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS',
        'Query params, headers, and JSON, text, XML, x-www-form-urlencoded, form data with files, GraphQL or binary bodies',
        'Bearer, Basic, API key, OAuth 2.0, Digest and AWS Signature v4 auth, or inherit it from the collection',
        'Save responses as examples, and keep cookies in a jar per account',
        'Pretty, raw, headers, cookies, timeline and console views of the response',
        'Several requests open at once in tabs, and Import cURL to start from a command',
        'Code: copy the request as cURL, JavaScript fetch, Python requests or HTTPie',
      ]} />
    </Row>

    <Row id="environments" eyebrow="Environments" flip green title={<>Write <code className="title-code">{'{{base_url}}'}</code> once.</>} media={<VariablesCard />}>
      <p>Keep local, staging and production side by side and switch from the top bar. Every request, script and collection run uses the active one.</p>
      <Ticks items={[
        'Variables in the URL, params, headers, body and auth',
        'Mark a value secret and it is masked on screen and hidden from the assistant',
        'Scripts can read and set them with pm.environment',
      ]} />
    </Row>

    <Row id="history" eyebrow="Collections and history" title="Every request you send is kept." media={<Shot name="history" alt="The history table with method, URL, status, duration and environment for each request" />}>
      <p>Group requests into collections. Each time you send one, the full request and response go into history, so you can open, filter or replay it later.</p>
      <Ticks items={[
        'Search history and filter it by method or status',
        'Open a past run to see exactly what was sent and what came back',
        'Delete single entries or clear history, with a confirmation first',
      ]} />
    </Row>

    <Row id="tests" eyebrow="Tests and scripts" flip green title="Postman-style tests, next to the response." media={<ProductVideo name="tests" label="forge / tests" />}>
      <p>Write pre-request and test scripts in JavaScript, or start from a snippet. After each send, every test shows as pass or fail.</p>
      <Ticks items={[
        <>The <code>pm</code> API you know: <code>pm.test</code>, <code>pm.expect</code>, <code>pm.response</code>, <code>pm.environment</code>, <code>pm.variables</code></>,
        'Scripts from imported Postman collections run unchanged',
        'console.log output in the Console tab',
      ]} />
    </Row>

    <Row id="runner" eyebrow="Collection runner" title="Run a whole collection and read the result." media={<ProductVideo name="runner" label="forge / runner" />}>
      <p>Choose the requests and their order, pick an environment and run. Results stream in one by one with their tests.</p>
      <Ticks items={[
        'Iterations, a delay between requests, and stop on the first failure',
        <>A CSV or JSON data file: one iteration per row, columns available as <code>{'{{variables}}'}</code> and <code>pm.iterationData</code></>,
        <>Values set with <code>pm.variables</code> carry over to the next request, and <code>pm.execution.setNextRequest</code> works</>,
        'Filter to the failures and open any request from its result',
      ]} />
    </Row>

    <section className="import-section green-band reveal" data-reveal id="import">
      <div><span className="eyebrow">Import and export</span><h2>Start where your API already is.</h2></div>
      <div className="import-options">
        <div><Upload size={17} /><strong>Postman collections</strong><span>Folders, requests and scripts come across, and you can export back to Postman format.</span></div>
        <div><Code2 size={17} /><strong>OpenAPI documents</strong><span>Every operation becomes a request in a new collection.</span></div>
        <div><Terminal size={17} /><strong>cURL commands</strong><span>Method, headers and body are filled in for you.</span></div>
      </div>
    </section>

    <section className="compare-section reveal" data-reveal id="compare">
      <div className="compare-heading">
        <span className="eyebrow">With the assistant</span>
        <h2>The slow parts,<br />done for you.</h2>
        <p>The same workspace works on its own. The assistant takes the parts that are usually tedious.</p>
      </div>
      <div className="comparison">
        <div className="comparison-head"><span>Task</span><strong>In Forge</strong><span>By hand</span></div>
        <div><span>Writing tests</span><b><Check size={15} /> Written and run by the assistant</b><span>One assertion at a time</span></div>
        <div><span>A failing request</span><b><Check size={15} /> Cause and fix, in points</b><span>Reading raw output</span></div>
        <div><span>Checking a collection</span><b><Check size={15} /> Runner, or “run my Users API”</b><span>Clicking through each request</span></div>
        <div><span>Existing Postman scripts</span><b><Check size={15} /> pm.* scripts run unchanged</b><span>Rewriting them</span></div>
      </div>
    </section>

    <section className="use-cases reveal" data-reveal>
      <div className="use-cases-intro"><span className="eyebrow">Who it is for</span><h2>One tool for the moments that slow teams down.</h2><p>The same workspace for writing an endpoint, checking an integration and keeping a suite green.</p></div>
      <div className="use-case-list">
        <article><span>01</span><div><h3>For backend engineers</h3><p>Hit the endpoint you just wrote. If it returns a 500, get the likely cause next to the response, apply the suggested change and resend.</p><Link to="/ai">How the assistant helps <ArrowRight size={14} /></Link></div></article>
        <article><span>02</span><div><h3>For integration work</h3><p>Keep each partner API in its own environment, see every call you made in history, and export collections back to Postman for the rest of the team.</p><a href="#environments">Environments <ArrowRight size={14} /></a></div></article>
        <article><span>03</span><div><h3>For QA</h3><p>Have the assistant write tests from real responses, run the collection against a CSV of cases, and filter the results to the failures.</p><a href="#runner">The runner <ArrowRight size={14} /></a></div></article>
      </div>
    </section>
  </Page>
}

function VariablesCard() {
  return <div className="vars-card" aria-label="Example environment with two variables, one of them secret">
    <div className="vars-head"><span><i />Production</span><small>Active</small></div>
    <div className="vars-row vars-label"><span>Variable</span><span>Value</span><span>Secret</span></div>
    <div className="vars-row"><code>base_url</code><code>https://api.example.com</code><span /></div>
    <div className="vars-row"><code>token</code><code>••••••••••••</code><span><Check size={13} /></span></div>
    <div className="vars-use"><b>GET</b><code><em>{'{{base_url}}'}</em>/users/1</code></div>
  </div>
}

// ------------------------------------------------------------------ /ai

export function AIPage(props: PageProps) {
  return <Page route="/ai" {...props}>
    <PageHead eyebrow="The assistant" title={<>Ask about a request.<br /><span className="accent-word">It sends it and reads the answer.</span></>} demo={<AskDemo />}>
      <p>The assistant works inside your workspace. It uses your environment, auth and saved requests, sends the real request, and answers from the response that came back.</p>
    </PageHead>

    <section className="page-video reveal" data-reveal>
      <ProductVideo name="ai" label="forge / request" />
      <p className="video-caption">A request returns 404. “Explain this error” gives the cause, what the response contained, the fix, and a next step it can run for you.</p>
    </section>

    <section className="workflow-section green-band reveal" data-reveal>
      <div>
        <span className="eyebrow">How it works</span>
        <h2>Ask in plain words.<br />It sends the request.</h2>
        <p>Answers come as short points colored by the status code, so you can see at a glance whether something failed and why.</p>
      </div>
      <ol>
        <li><b>01</b><div><strong>Ask</strong><span>“Get user 42 and tell me why it fails.”</span></div></li>
        <li><b>02</b><div><strong>It sends</strong><span>The real request goes out with your variables. POST, PUT, PATCH and DELETE wait for your OK.</span></div></li>
        <li><b>03</b><div><strong>It explains</strong><span>Cause, fix and next step as short points. One click applies the fix and resends.</span></div></li>
      </ol>
    </section>

    <section className="ask-section reveal" data-reveal>
      <div className="section-intro"><span className="eyebrow">What you can ask</span><h2>Things people ask it every day.</h2></div>
      <div className="ask-grid">
        {[
          ['“Why does this return 401?”', 'Reads the response and your auth settings, and says what is missing.'],
          ['“Send it and explain the result.”', 'Sends the request in the editor and explains what came back.'],
          ['“Write tests for this response.”', 'Writes pm.test checks from the real response, runs them, and fixes any that fail before handing them over.'],
          ['“Run my Users API collection.”', 'Runs the collection and lists the requests and tests that failed.'],
          ['“Which of my saved requests use the orders endpoint?”', 'Looks through your collections and saved requests.'],
          ['“What failed in my last few runs?”', 'Checks your recent history and points out the errors.'],
        ].map(([q, a]) => <article key={q}><h3>{q}</h3><p>{a}</p></article>)}
      </div>
    </section>

    <section className="capability-band reveal" data-reveal>
      <div><span className="eyebrow">Limits</span><h2>What it will not do on its own.</h2></div>
      <div className="capability-copy">
        <p><strong>Change data without asking</strong><br />A POST, PUT, PATCH or DELETE is shown to you first, with the exact method and URL, and only sent when you confirm.</p>
        <p><strong>Send your secrets somewhere new</strong><br />It asks before sending tokens or secret variables to a host you have not used, and secret values are hidden from it.</p>
        <p><strong>Keep going forever</strong><br />It sends at most three requests for one question. Its answers can still be wrong, so check a fix before relying on it.</p>
      </div>
    </section>
  </Page>
}

// ------------------------------------------------------------------ /security

const SECURITY: { id: string; title: string; intro: string; items: string[] }[] = [
  {
    id: 'assistant', title: 'The assistant',
    intro: 'The assistant can send requests for you, so it works under tighter rules than you do.',
    items: [
      'Requests that change data (POST, PUT, PATCH, DELETE) are shown to you first and sent only after you confirm that exact method and URL.',
      'Sending credentials or secret variables to a host that is not already part of your work needs your confirmation.',
      'Tokens, passwords and variables marked secret are masked before anything reaches the AI provider, including when a server echoes them back in a response.',
      'It sends at most three requests per question, and a request it could not read correctly is never sent.',
    ],
  },
  {
    id: 'network', title: 'Requests to other servers',
    intro: 'Requests are sent from the Forge server, so it is careful about where they can go.',
    items: [
      'Private, loopback, link-local and other internal addresses are blocked, so a request cannot be used to reach the network Forge runs in.',
      'The check runs on every redirect, and the connection goes to the exact address that was checked, so a DNS change between the check and the request does not get around it.',
      'Certificates are verified by default. Redirects are limited, and you can turn verification off per request when you need to.',
    ],
  },
  {
    id: 'scripts', title: 'Scripts',
    intro: 'Pre-request and test scripts are JavaScript, and they run isolated from the server.',
    items: [
      'Each script runs in its own sandboxed JavaScript engine, with no access to the network, files or the server process.',
      'A script is stopped after 3 seconds or 128 MB of memory, so an endless loop cannot hold anything up.',
    ],
  },
  {
    id: 'accounts', title: 'Accounts and sign-in',
    intro: 'Passwords and sessions are handled with the usual safeguards.',
    items: [
      'Passwords are stored only as bcrypt hashes.',
      'After five wrong passwords in 15 minutes, sign-in for that account pauses for a while.',
      'Access tokens last an hour, and refresh tokens a week.',
      'Rate limits apply to sign-in, sign-up, sent requests, collection runs, imports and the assistant.',
    ],
  },
  {
    id: 'app', title: 'The web app',
    intro: 'Settings that protect the app in the browser and on the server.',
    items: [
      'A Content Security Policy limits what the page can load, and HTTPS is enforced with HSTS in production.',
      'API responses are never cached by the browser.',
      'In production the server refuses to start with weak or default secret keys, and the API documentation pages are turned off.',
    ],
  },
]

export function SecurityPage(props: PageProps) {
  return <Page route="/security" {...props}>
    <PageHead eyebrow="Security" title={<>Careful with your data<br /><span className="accent-word">and your servers.</span></>} demo={<GuardDemo />}>
      <p>How Forge keeps the assistant, your requests and your account in check. For what is stored and who sees it, read the <Link to="/privacy">privacy page</Link>.</p>
      <PageIndex items={SECURITY.map(s => ({ href: `#${s.id}`, label: s.title }))} />
    </PageHead>
    {SECURITY.map((s, i) => (
      <section key={s.id} id={s.id} className={`detail-section reveal ${i % 2 === 0 ? 'green-band' : ''}`} data-reveal>
        <div><span className="eyebrow">{String(i + 1).padStart(2, '0')}</span><h2>{s.title}</h2><p>{s.intro}</p></div>
        <ul>{s.items.map(item => <li key={item}><Check size={15} />{item}</li>)}</ul>
      </section>
    ))}
    <section className="detail-section reveal" data-reveal id="your-part">
      <div><span className="eyebrow">Your part</span><h2>What to keep in mind</h2><p>A few things Forge cannot decide for you.</p></div>
      <ul>
        <li><Check size={15} />Mark tokens and passwords as secret in your environments. Unmarked values are treated like any other text.</li>
        <li><Check size={15} />Only send requests to systems you own or are allowed to test.</li>
        <li><Check size={15} />Read what the assistant proposes before you confirm a change.</li>
      </ul>
    </section>
  </Page>
}
