import { useEffect, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { Bot, ChevronDown, Clock3, Code2, Folder, History, Plus, Send, Settings, Sparkles, X, ArrowRight, Check, Upload, Terminal, ShieldCheck, Menu } from 'lucide-react'
import DashboardConnected from './DashboardConnected'
import { currentWorkspaceId } from './api'
import { hasPendingInvite, rememberInviteFromUrl } from './workspaces'
import { CALLBACK_PATH, runCallbackPage } from './oauthSignIn'
import { PublicDocs } from './components/dashboard/PublicDocs'
import '../styles.css'
import './landing.css'
import './refinements.css'
import './landing-light.css'
import './landing-content.css'
import './api-visual.css'
import './final-image-fix.css'
import './send-button-clean.css'
import './dashboard-flat.css'
import './semantic-syntax.css'
import './request-editor.css'
import './topbar-refinement.css'
import './proof-motion.css'
import './proof-style.css'
import './auth.css'
import './auth-error.css'
import './auth-refinement.css'
import './auth-artwork.css'
import './auth-motion.css'
import './auth-layout-fix.css'
import './auth-editor.css'
import './forge-brand.css'
import './forge-footer.css'
import './forge-auth-brand.css'
import './sticky-nav.css'
import './landing-dots.css'
import './dashboard-theme.css'
import './ai-theme.css'
import './dashboard-header-fix.css'
import './dashboard-scroll.css'
import './theme-toggle.css'
import './new-request-light.css'
import './sticky-nav-top.css'
import './landing-rhythm.css'
import './auth-fields.css'
import './password-rules.css'
import './username-field.css'
import './auth-transition.css'
import './auth-inputs.css'
import './auth-form-transition.css'
import { api } from './api'
import { ConnectedAuth as Auth } from './ConnectedAuth'
import { Landing, LegalPage } from './Landing'
import { AIPage, FeaturesPage, SecurityPage } from './site/pages'
import { currentRoute, type Route } from './site/chrome'
import './landing-live.css'
import './scroll-motion.css'

const nav = [{ label: 'Collections', icon: Folder }, { label: 'Environments', icon: Code2 }, { label: 'History', icon: History }, { label: 'AI assistant', icon: Sparkles }]
const tabs = ['Params', 'Authorization', 'Headers', 'Body', 'Scripts', 'Settings']

function LegacyWorkspace() {
  const [url, setUrl] = useState('https://api.example.com/users')
  const [sent, setSent] = useState(false)
  const [activeNav, setActiveNav] = useState('Collections')
  const [activeTab, setActiveTab] = useState('Params')
  const [lightTheme, setLightTheme] = useState(true)
  const send = () => setSent(true)
  const reset = () => { setUrl(''); setSent(false) }
  const logout = () => { localStorage.removeItem('api_studio_access_token'); localStorage.removeItem('api_studio_refresh_token'); window.location.reload() }
  useEffect(() => { const actions = document.querySelector('.workspace-app .top-actions'); if (!actions) return; const theme = document.createElement('button'); theme.className = 'theme-toggle'; theme.textContent = lightTheme ? '☾' : '☀'; theme.title = lightTheme ? 'Switch to dark theme' : 'Switch to light theme'; theme.setAttribute('aria-label', theme.title); theme.onclick = () => setLightTheme(value => !value); const out = document.createElement('button'); out.className = 'logout-button'; out.textContent = 'Log out'; out.onclick = logout; actions.prepend(theme); actions.prepend(out); return () => { theme.remove(); out.remove() } }, [lightTheme])
  return <div className={`app-shell workspace-app ${lightTheme ? 'light-theme' : ''}`}>
    <header className="topbar"><div className="brand"><span className="brand-mark">A</span><span>API Studio</span><span className="brand-ai">AI</span></div><button className="workspace-switcher">Personal workspace <ChevronDown size={14}/></button><div className="top-actions"><button className="quiet-button">⌘ K</button><button className="icon-button" aria-label="Notifications"><Clock3 size={16}/></button><button className="avatar">V</button></div></header>
    <div className="workspace"><aside className="rail"><button className="new-request" onClick={reset}><Plus size={17}/> New request <kbd>⌘ N</kbd></button><nav>{nav.map(({ label, icon: Icon }) => <button key={label} className={`nav-item ${activeNav === label ? 'active' : ''}`} onClick={() => setActiveNav(label)}><Icon size={16}/>{label}</button>)}</nav><div className="rail-bottom"><button className="nav-item"><Settings size={16}/>Settings</button></div></aside>
      <main className="main-panel"><div className="request-tabs"><button className="request-tab active">Untitled request <X size={13}/></button><button className="add-tab" onClick={reset}><Plus size={16}/></button></div><section className="builder"><div className="builder-toolbar"><div className="crumb">Workspace <span>/</span> New request</div><div className="toolbar-actions"><button className="quiet-button">Import cURL</button><button className="quiet-button"><Sparkles size={14}/> AI Generate</button><button className="primary-button" onClick={send}><Send size={14}/>Send <kbd>⌘ ↵</kbd></button></div></div><div className="request-line"><select aria-label="HTTP method"><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option></select><input value={url} onChange={e => setUrl(e.target.value)} aria-label="Request URL" placeholder="https://"/><button className="save-button">Save</button></div><div className="section-tabs">{tabs.map(tab => <button key={tab} className={`section-tab ${activeTab === tab ? 'active' : ''}`} onClick={() => setActiveTab(tab)}>{tab}{tab === 'Headers' && <span>2</span>}</button>)}</div><div className="parameters"><div className="table-heading"><span>{activeTab === 'Params' ? 'Query parameters' : activeTab}</span><button className="text-button"><Plus size={13}/>Add {activeTab === 'Params' ? 'parameter' : 'item'}</button></div><div className="parameter-row"><input type="checkbox" defaultChecked/><input placeholder="Key"/><input placeholder="Value"/><button className="remove-button">×</button></div><div className="parameter-row muted-row"><input type="checkbox"/><input placeholder="Key"/><input placeholder="Value"/><button className="remove-button">×</button></div></div><div className="response-header"><div><span className="eyebrow">Response</span><span className={`response-meta ${sent ? 'success' : ''}`}>{sent ? '200 OK · 184 ms' : 'Ready to send'}</span></div><button className="quiet-button" onClick={() => setSent(false)}>Clear</button></div><div className="response-viewer">{sent ? <pre className="json-response">{'{\n  "data": [\n    { "id": 1, "name": "Ada Lovelace" },\n    { "id": 2, "name": "Grace Hopper" }\n  ],\n  "total": 2\n}'}</pre> : <div className="empty-response"><span className="response-symbol">→</span><strong>Send a request to inspect the response</strong><span>Status, headers, timing, and body will appear here.</span></div>}</div></section></main>
      <aside className="ai-panel"><div className="panel-heading"><div><span className="eyebrow">Workspace tool</span><h2><Bot size={16}/>AI assistant</h2></div><button className="icon-button"><X size={16}/></button></div><div className="ai-context">Current request<br/><strong>GET /users</strong></div><div className="suggestions"><button>Explain this request</button><button>Add authentication</button><button>Generate response tests</button></div><div className="ai-footer"><input placeholder="Ask about this request…"/><button className="send-ai"><Send size={14}/></button></div></aside>
    </div></div>
}

/** The dashboard for the current workspace. Switching workspaces opens it afresh (data, tabs, AI chat). */
function Workspace() {
  const [key, setKey] = useState(() => currentWorkspaceId() || 'default')
  return <DashboardConnected key={key} onSwitchWorkspace={id => setKey(`${id}-${Date.now()}`)} />
}

function LegacyAuth({ mode, onBack, onSwitch, onSuccess }: { mode: 'login' | 'signup'; onBack: () => void; onSwitch: (mode: 'login' | 'signup') => void; onSuccess?: () => void }) {
  const signup = mode === 'signup'; const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [username, setUsername] = useState(''); const [error, setError] = useState(''); const [loading, setLoading] = useState(false)
  const submit = async (event: Event) => { event.preventDefault(); const fields = Array.from(document.querySelectorAll('.auth-form input:not([type="checkbox"])')) as HTMLInputElement[]; const formEmail = signup ? fields[1]?.value : fields[0]?.value; const formPassword = signup ? fields[2]?.value : fields[1]?.value; const formUsername = signup ? fields[0]?.value : ''; setLoading(true); setError(''); try { const result = signup ? await api.auth.register({ email: formEmail || '', username: formUsername || '', password: formPassword || '' }) : await api.auth.login({ email: formEmail || '', password: formPassword || '' }); if (!signup) { const tokens = result as { access_token: string; refresh_token: string }; localStorage.setItem('api_studio_access_token', tokens.access_token); localStorage.setItem('api_studio_refresh_token', tokens.refresh_token) } onSuccess?.() } catch (err) { setError(err instanceof Error ? err.message : 'Unable to complete authentication.') } finally { setLoading(false) } }
  useEffect(() => { const form = document.querySelector('.auth-form form'); form?.addEventListener('submit', submit); return () => form?.removeEventListener('submit', submit) }, [submit])
  return <div className="auth-page"><section className="auth-context"><button className="brand auth-brand" onClick={onBack}><span className="brand-mark">A</span><span>API Studio</span><span className="brand-ai">AI</span></button><div className="auth-message"><span className="eyebrow">A clearer API workflow</span><h1>{signup ? 'Start with the request.' : 'Welcome back to the workbench.'}</h1><p>{signup ? 'Build, inspect, and understand every request in one focused workspace.' : 'Your collections, environments, and request history are ready when you are.'}</p></div><div className="auth-api-map"><div className="auth-endpoint endpoint-one"><b>GET</b><span>/users</span></div><div className="auth-endpoint endpoint-two"><b>POST</b><span>/collections</span></div><div className="auth-endpoint endpoint-three"><b>200</b><span>response</span></div><i className="auth-path path-one"/><i className="auth-path path-two"/></div><button className="auth-back" onClick={onBack}>← Back to overview</button></section><section className="auth-form-side"><div className="auth-form"><div className="auth-form-heading"><span className="eyebrow">{signup ? 'Create account' : 'Sign in'}</span><h2>{signup ? 'Build with clarity.' : 'Good to see you.'}</h2><p>{signup ? 'Create your workspace and make your next request easier to understand.' : 'Continue to your API workspace.'}</p></div><form onSubmit={e => e.preventDefault()}>{signup && <label>Full name<input type="text" placeholder="Ada Lovelace" /></label>}<label>Work email<input type="email" placeholder="you@company.com" /></label><label>Password<input type="password" placeholder="At least 8 characters" /></label>{signup && <label className="check-label"><input type="checkbox"/> <span>I agree to the terms and privacy policy.</span></label>}<button className="primary-button auth-submit">{signup ? 'Create workspace' : 'Log in'} <ArrowRight size={15}/></button></form>{!signup && <button className="forgot">Forgot your password?</button>}<div className="auth-switch">{signup ? 'Already have an account?' : 'New to API Studio AI?'} <button onClick={() => onSwitch(signup ? 'login' : 'signup')}>{signup ? 'Log in' : 'Sign up free'}</button></div></div></section></div>
}

type Page = 'site' | 'develop' | 'login' | 'signup'

// Back from "Continue with Google / GitHub": the server put a one-time ticket (or the reason it failed) in the fragment
const returned = new URLSearchParams(window.location.hash.replace(/^#/, ''))
const loginTicket = returned.get('login_ticket')
const loginError = returned.get('login_error') || ''
if (loginTicket || loginError) history.replaceState(null, '', window.location.pathname)

function App({ error = '' }: { error?: string }) {
  // an invite link opened while signed out: go straight to sign up / log in, then join
  const [page, setPage] = useState<Page>(error ? 'login' : hasPendingInvite() && !localStorage.getItem('api_studio_access_token') ? 'signup' : 'site')
  const [route, setRoute] = useState<Route>(currentRoute())
  useEffect(() => {
    const sync = () => { setRoute(currentRoute()); setPage(p => (p === 'develop' ? p : 'site')) }
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    return () => { window.removeEventListener('popstate', sync); window.removeEventListener('hashchange', sync) }
  }, [])
  const login = () => setPage('login')
  const signup = () => setPage('signup')
  const home = () => { if (location.pathname !== '/') history.pushState(null, '', '/'); setRoute('/'); setPage('site') }
  if (page === 'login' || page === 'signup') return <Auth mode={page} onBack={() => setPage('site')} onSwitch={setPage} initialError={error} />
  if (page === 'site') {
    if (route === '/features') return <FeaturesPage onLogin={login} onSignup={signup} />
    if (route === '/ai') return <AIPage onLogin={login} onSignup={signup} />
    if (route === '/security') return <SecurityPage onLogin={login} onSignup={signup} />
    if (route === '/privacy' || route === '/terms') return <LegalPage kind={route === '/privacy' ? 'privacy' : 'terms'} onLogin={login} onSignup={signup} />
    return <Landing onDevelop={() => setPage('develop')} onLogin={login} onSignup={signup} />
  }
  return <><div className="develop-bar"><button className="brand" onClick={home}><span className="brand-mark">F</span><span>Forge</span><span className="brand-ai">AI</span></button><span className="develop-label">Develop</span><button className="quiet-button" onClick={home}>← Back to overview</button></div><Workspace /></>
}
rememberInviteFromUrl()
const publicDocs = window.location.pathname.match(/^\/documentation\/([A-Za-z0-9_-]{6,32})\/?$/)
if (publicDocs) createRoot(document.getElementById('root')!).render(<PublicDocs publicId={publicDocs[1]} />)  // published docs: no sign-in
else if (window.location.pathname === CALLBACK_PATH) runCallbackPage(document.getElementById('root')!)  // OAuth sign-in popup: no app
else if (loginTicket) {
  api.auth.exchange(loginTicket)
    .then(tokens => { localStorage.setItem('api_studio_access_token', tokens.access_token); localStorage.setItem('api_studio_refresh_token', tokens.refresh_token) })
    .then(() => createRoot(document.getElementById('root')!).render(<App />))  // signed in: the landing page opens the workspace
    .catch(err => createRoot(document.getElementById('root')!).render(<App error={err instanceof Error ? err.message : 'Sign-in failed. Try again.'} />))
} else createRoot(document.getElementById('root')!).render(<App error={loginError} />)
