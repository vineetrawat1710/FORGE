import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { ArrowRight, Check, Eye, EyeOff, Loader2, X } from 'lucide-react'
import { api } from './api'
import { GitHubIcon, GoogleIcon } from './components/BrandIcons'

type Mode = 'login' | 'signup'
type Props = { mode: Mode; onBack: () => void; onSwitch: (mode: Mode) => void; onSuccess?: () => void; initialError?: string }

const RULES = [
  { label: 'At least 8 characters', test: (v: string) => v.length >= 8 },
  { label: 'One uppercase letter', test: (v: string) => /[A-Z]/.test(v) },
  { label: 'One lowercase letter', test: (v: string) => /[a-z]/.test(v) },
  { label: 'One number', test: (v: string) => /\d/.test(v) },
  { label: 'One special character', test: (v: string) => /[^A-Za-z0-9]/.test(v) },
]
const emailProblem = (v: string) => (!v.trim() ? 'Enter your email.' : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? 'Enter a valid email, like you@example.com.' : '')
const usernameProblem = (v: string) => (!v.trim() ? 'Choose a username.' : !/^[A-Za-z0-9_]{3,20}$/.test(v.trim()) ? 'Use 3–20 letters, numbers or underscores.' : '')

/** Left panel: a short real recording of the app (not the landing page's animated demo). */
const CLIPS: Record<Mode, { src: string; poster: string; caption: string }> = {
  login: { src: '/media/runner-zoom.mp4', poster: '/media/runner-zoom.jpg', caption: 'Run a whole collection: every request, its status and its tests in one pass.' },
  signup: { src: '/media/tests-zoom.mp4', poster: '/media/tests-zoom.jpg', caption: 'Add a test from a snippet, send, and see it pass.' },
}

function AuthVideo({ mode }: { mode: Mode }) {
  const clip = CLIPS[mode]
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  return <figure className="auth-video">
    <div className="auth-video-frame">
      <div className="auth-video-top"><span>● ● ●</span><span>forge</span><span /></div>
      <video key={clip.src} src={clip.src} poster={clip.poster} muted playsInline loop autoPlay={!reduce} controls={reduce} preload="metadata" aria-label={clip.caption} />
    </div>
    <figcaption>{clip.caption}</figcaption>
  </figure>
}

const SOCIAL: Record<string, { label: string; Icon: typeof GoogleIcon }> = { google: { label: 'Google', Icon: GoogleIcon }, github: { label: 'GitHub', Icon: GitHubIcon } }

/** "Continue with Google / GitHub": a plain link to the server, which sends you to the provider and back. */
function SocialButtons() {
  const [providers, setProviders] = useState<string[]>([])
  const [going, setGoing] = useState('')
  useEffect(() => { api.auth.providers().then(r => setProviders(r.providers)).catch(() => setProviders([])) }, [])
  // coming back with the browser's Back button: the page is restored from cache with the spinner still on
  useEffect(() => { const reset = () => setGoing(''); window.addEventListener('pageshow', reset); return () => window.removeEventListener('pageshow', reset) }, [])
  if (!providers.length) return null
  return <>
    <div className="social-buttons">
      {providers.filter(p => SOCIAL[p]).map(p => {
        const { label, Icon } = SOCIAL[p]
        return <a key={p} className="social-button" href={`/api/v1/auth/oauth/${p}/start`} aria-label={`Continue with ${label}`} aria-disabled={!!going} onClick={event => { if (going) event.preventDefault(); else setGoing(p) }}>
          {going === p ? <Loader2 size={17} className="spin" /> : <Icon />}<span>{label}</span>
        </a>
      })}
    </div>
    <div className="auth-divider"><span>or</span></div>
  </>
}

export function ConnectedAuth({ mode, onBack, onSwitch, onSuccess, initialError = '' }: Props) {
  const signup = mode === 'signup'
  const [values, setValues] = useState({ email: '', username: '', password: '' })
  const [touched, setTouched] = useState({ email: false, username: false })
  const [agreed, setAgreed] = useState(false)
  const [loading, setLoading] = useState<'' | 'login' | 'signup'>('')
  const [error, setError] = useState(initialError)
  const [showPassword, setShowPassword] = useState(false)
  const [capsLock, setCapsLock] = useState(false)
  const firstField = useRef<HTMLInputElement>(null)

  // A fresh form whenever you switch between Log in and Sign up (no errors carried over).
  const firstMode = useRef(true)
  useEffect(() => {
    if (firstMode.current) { firstMode.current = false } else setError('')  // a sign-in error stays until you switch
    setTouched({ email: false, username: false }); setShowPassword(false); setCapsLock(false)
    setValues(v => ({ ...v, password: '' }))
    firstField.current?.focus()
  }, [mode])

  const set = (field: keyof typeof values) => (event: { target: { value: string } }) => {
    setValues(v => ({ ...v, [field]: event.target.value }))
    if (error) setError('')
  }
  const emailError = touched.email ? emailProblem(values.email) : ''
  const usernameError = signup && touched.username ? usernameProblem(values.username) : ''
  const passwordOk = RULES.every(rule => rule.test(values.password))
  const caps = (event: KeyboardEvent<HTMLInputElement>) => setCapsLock(event.getModifierState?.('CapsLock') ?? false)

  const finishLogin = async (email: string, password: string) => {
    const tokens = await api.auth.login({ email, password })
    localStorage.setItem('api_studio_access_token', tokens.access_token)
    localStorage.setItem('api_studio_refresh_token', tokens.refresh_token)
    onSuccess?.()
    // only the home page opens the workspace for someone signed in: signing in from /security, /ai, /features… goes there
    if (window.location.pathname !== '/') history.replaceState(null, '', '/' + window.location.search)
    window.location.reload()
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setTouched({ email: true, username: true })
    const email = values.email.trim()
    if (emailProblem(email) || (signup && (usernameProblem(values.username) || !passwordOk || !agreed)) || !values.password) return
    setError('')
    setLoading(signup ? 'signup' : 'login')
    try {
      if (signup) {
        await api.auth.register({ email, username: values.username.trim(), password: values.password })
        setLoading('login')
      }
      await finishLogin(email, values.password)  // signing up logs you straight in
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.')
      setLoading('')
    }
  }

  const busyLabel = loading === 'signup' ? 'Creating your account…' : loading === 'login' ? 'Logging in…' : ''

  return <div className="auth-page">
    <section className="auth-context auth-context-v2">
      <button className="brand auth-brand" onClick={onBack} aria-label="Forge home"><span className="brand-mark">F</span><span>Forge</span><span className="brand-ai">AI</span></button>
      <div className="auth-side-copy">
        <span className="eyebrow">Recorded in Forge</span>
        <p>{signup ? 'Requests, collections, tests, a collection runner and an assistant that explains every response.' : 'Your collections, environments and history are where you left them.'}</p>
      </div>
      <AuthVideo mode={mode} />
      <button className="auth-back" onClick={onBack}>← Back to overview</button>
    </section>

    <section className="auth-form-side">
      <div className="auth-form">
        <div className="auth-form-heading">
          <h2>{signup ? 'Create your account' : 'Log in to Forge'}</h2>
          <p>{signup ? 'Free during early access.' : 'Welcome back.'}</p>
        </div>
        <SocialButtons />
        <form onSubmit={submit} noValidate>
          <label>Email
            <input ref={firstField} name="email" type="email" autoComplete={signup ? 'email' : 'username'} inputMode="email" placeholder="you@example.com"
              value={values.email} onChange={set('email')} onBlur={() => { if (values.email.trim()) setTouched(t => ({ ...t, email: true })) }}
              aria-invalid={!!emailError} aria-describedby={emailError ? 'email-error' : undefined} />
            {emailError && <span className="field-error" id="email-error">{emailError}</span>}
          </label>

          {signup && <label>Username
            <input name="username" autoComplete="nickname" placeholder="ada_lovelace" maxLength={20}
              value={values.username} onChange={set('username')} onBlur={() => { if (values.username.trim()) setTouched(t => ({ ...t, username: true })) }}
              aria-invalid={!!usernameError} aria-describedby="username-hint" />
            <span className={usernameError ? 'field-error' : 'field-hint'} id="username-hint">{usernameError || '3–20 letters, numbers or underscores.'}</span>
          </label>}

          <label>Password
            <div className="password-input">
              <input name="password" type={showPassword ? 'text' : 'password'} autoComplete={signup ? 'new-password' : 'current-password'}
                placeholder={signup ? 'At least 8 characters' : ''} value={values.password} onChange={set('password')} onKeyDown={caps} onKeyUp={caps} onBlur={() => setCapsLock(false)} />
              <button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(v => !v)}>{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button>
            </div>
            {capsLock && <span className="field-warning" role="status">Caps Lock is on.</span>}
          </label>

          {signup && <div className={`password-rules ${values.password ? 'started' : ''}`} aria-live="polite">
            {RULES.map(rule => {
              const valid = rule.test(values.password)
              const state = valid ? 'valid' : values.password ? 'invalid' : 'pending'
              return <div key={rule.label} className={state}>{valid ? <Check size={14} /> : state === 'invalid' ? <X size={14} /> : <i className="rule-dot" />}<span>{rule.label}</span></div>
            })}
          </div>}

          {signup && <label className="check-label"><input type="checkbox" checked={agreed} onChange={event => setAgreed(event.target.checked)} /> <span>I agree to the <a href="/terms" target="_blank" rel="noopener">terms</a> and <a href="/privacy" target="_blank" rel="noopener">privacy policy</a>.</span></label>}

          {error && <div className="auth-error" role="alert">{error}</div>}

          <button disabled={!!loading || (signup && (!agreed || !passwordOk))} className="primary-button auth-submit">
            {loading ? <><Loader2 size={15} className="spin" /> {busyLabel}</> : <>{signup ? 'Create account' : 'Log in'} <ArrowRight size={15} /></>}
          </button>
        </form>
        <div className="auth-switch">{signup ? 'Already have an account?' : 'New to Forge?'} <button type="button" onClick={() => onSwitch(signup ? 'login' : 'signup')}>{signup ? 'Log in' : 'Create an account'}</button></div>
      </div>
    </section>
  </div>
}
