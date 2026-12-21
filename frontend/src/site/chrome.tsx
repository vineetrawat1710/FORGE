import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'

export type Route = '/' | '/features' | '/ai' | '/security' | '/privacy' | '/terms'
export const ROUTES: Route[] = ['/', '/features', '/ai', '/security', '/privacy', '/terms']

export function currentRoute(): Route {
  const legacy = location.hash.replace(/^#/, '')  // old #/privacy links
  const path = (ROUTES as string[]).includes(legacy) ? legacy : location.pathname.replace(/\/+$/, '') || '/'
  return (ROUTES as string[]).includes(path) ? (path as Route) : '/'
}

/** Client-side navigation: '/ai', or '/#pricing' for a section of the landing page. */
export function navigate(to: string) {
  const [path, anchor] = to.split('#')
  const target = path || '/'
  if (target !== location.pathname || location.hash) history.pushState(null, '', target)
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.setTimeout(() => {
    if (anchor) document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    else window.scrollTo({ top: 0 })
  }, 30)
}

export function Link({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return  // let new-tab clicks through
    event.preventDefault()
    navigate(to)
  }
  return <a href={to} className={className} onClick={onClick}>{children}</a>
}

const NAV: { to: string; label: string; route?: Route }[] = [
  { to: '/features', label: 'Product', route: '/features' },
  { to: '/ai', label: 'AI', route: '/ai' },
  { to: '/security', label: 'Security', route: '/security' },
  { to: '/#pricing', label: 'Pricing' },
]

export function SiteNav({ route, onLogin, onSignup }: { route: Route; onLogin: () => void; onSignup: () => void }) {
  const nav = useRef<HTMLElement>(null)
  // Same behaviour as before: the bar fades out after a few idle seconds while scrolled down.
  useEffect(() => {
    let timer: number | undefined
    const show = () => {
      nav.current?.classList.remove('nav-idle')
      window.clearTimeout(timer)
      if (window.scrollY > 80) timer = window.setTimeout(() => { if (window.scrollY > 80) nav.current?.classList.add('nav-idle') }, 3000)
    }
    window.addEventListener('scroll', show, { passive: true })
    window.addEventListener('mousemove', show, { passive: true })
    show()
    return () => { window.removeEventListener('scroll', show); window.removeEventListener('mousemove', show); window.clearTimeout(timer) }
  }, [])
  return (
    <header className="landing-nav" ref={nav}>
      <Link to="/" className="brand"><span className="brand-mark">F</span><span>Forge</span><span className="brand-ai">AI</span></Link>
      <nav className="landing-links">
        {NAV.map(item => <Link key={item.to} to={item.to} className={item.route === route ? 'active' : undefined}>{item.label}</Link>)}
      </nav>
      <div className="landing-actions">
        <button className="quiet-button" onClick={onLogin}>Log in</button>
        <button className="outline-button" onClick={onSignup}>Sign up free <ArrowRight size={14} /></button>
      </div>
    </header>
  )
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <span className="brand"><span className="brand-mark">F</span><span>Forge</span><span className="brand-ai">AI</span></span>
      <span className="footer-links">
        <Link to="/features">Product</Link><Link to="/ai">AI</Link><Link to="/security">Security</Link>
        <Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link>
      </span>
      <span>© 2026 Forge</span>
    </footer>
  )
}

/** Scroll-reveal for [data-reveal] blocks on any page. */
export function useReveal(root: React.RefObject<HTMLElement | null>, key: unknown) {
  useEffect(() => {
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting) { entry.target.classList.add('is-visible'); observer.unobserve(entry.target) }
    }), { threshold: .1, rootMargin: '0px 0px -8% 0px' })
    root.current?.querySelectorAll('[data-reveal]').forEach(node => observer.observe(node))
    return () => observer.disconnect()
  }, [root, key])
}

const reduce = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** A real screen recording of the app: muted, inline, and only playing while on screen. */
export function ProductVideo({ name, label, loop = true, onEnded, onProgress }: {
  name: 'ai' | 'tests' | 'runner'
  label: string
  loop?: boolean
  onEnded?: () => void
  onProgress?: (fraction: number) => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = video.current
    if (!el || reduce()) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) el.play().catch(() => {})
      else el.pause()
    }, { threshold: .35 })
    observer.observe(el)
    return () => observer.disconnect()
  }, [name])
  return (
    <Frame title={label}>
      <video
        ref={video}
        key={name}
        src={`/media/${name}.mp4`}
        poster={`/media/${name}.jpg`}
        muted
        playsInline
        loop={loop}
        preload="metadata"
        controls={reduce()}
        aria-label={label}
        onEnded={onEnded}
        onTimeUpdate={event => onProgress?.(event.currentTarget.currentTime / (event.currentTarget.duration || 1))}
      />
    </Frame>
  )
}

/** Browser-window frame, same look as the hero preview. */
export function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <figure className="media-frame">
      <div className="media-top"><span className="window-dots">● ● ●</span><span>{title}</span><span /></div>
      {children}
    </figure>
  )
}

export function Shot({ name, alt }: { name: 'builder' | 'history'; alt: string }) {
  return <Frame title={`forge / ${name === 'builder' ? 'request' : 'history'}`}><img src={`/media/${name}.jpg`} alt={alt} loading="lazy" width={1280} height={800} /></Frame>
}
