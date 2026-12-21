import { Bot, Check, ChevronDown, Clock3, FolderOpen, History, Layers, Download, Keyboard, LogOut, Settings, Sparkles, UserRound } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { EnvironmentSelector } from './EnvironmentSelector'
import type { CollectionSummary, EnvironmentSummary, RequestItem } from '../../types/api'
import { GlobalSearch } from './GlobalSearch'
import { api } from '../../api'

type TopNavigationProps = {
  lightTheme: boolean
  aiOpen: boolean
  showAIToggle?: boolean
  activeNav: string
  environments: EnvironmentSummary[]
  requests: RequestItem[]
  collections: CollectionSummary[]
  onOpenRequest: (request: RequestItem) => void
  onRefreshEnvironments: () => void
  onNavigate: (nav: string) => void
  onToggleTheme: () => void
  onToggleAI: () => void
  onLogout: () => void
}

type Me = { username: string; email: string }

const SECTIONS = [
  { nav: 'Collections', icon: FolderOpen },
  { nav: 'Environments', icon: Layers },
  { nav: 'History', icon: History },
  { nav: 'AI Assistant', icon: Sparkles },
]

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Closes a popover on outside click or Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open, close])
  return ref
}

export function TopNavigation({ lightTheme, aiOpen, showAIToggle = true, activeNav, environments, requests, collections, onOpenRequest, onRefreshEnvironments, onNavigate, onToggleTheme, onToggleAI, onLogout }: TopNavigationProps) {
  const [menu, setMenu] = useState<'workspace' | 'profile' | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const close = () => setMenu(null)
  const workspaceRef = useDismiss(menu === 'workspace', close)
  const profileRef = useDismiss(menu === 'profile', close)

  useEffect(() => {
    api.auth.me().then(user => setMe(user as Me)).catch(() => setMe(null))
  }, [])

  const initial = (me?.username || me?.email || '?').charAt(0).toUpperCase()
  const go = (nav: string) => { onNavigate(nav); close() }

  const account = me && (
    <div className="menu-account">
      <span className="menu-avatar">{initial}</span>
      <div><strong>{me.username}</strong><small>{me.email}</small></div>
    </div>
  )

  return <header className="topbar">
    <div className="brand"><span className="brand-mark">A</span><span>API Studio</span><span className="brand-ai">AI</span></div>

    <div className="menu-anchor" ref={workspaceRef}>
      <button className="workspace-switcher" aria-haspopup="menu" aria-expanded={menu === 'workspace'} onClick={() => setMenu(m => m === 'workspace' ? null : 'workspace')}>
        Personal workspace <ChevronDown size={14} className={menu === 'workspace' ? 'chev open' : 'chev'} />
      </button>
      {menu === 'workspace' && (
        <div className="top-menu workspace-menu" role="menu">
          <div className="menu-title">Personal workspace</div>
          {account}
          <div className="menu-stats">
            <span>{plural(collections.length, 'collection')}</span>
            <span>{plural(requests.length, 'request')}</span>
            <span>{plural(environments.length, 'environment')}</span>
          </div>
          <div className="menu-sep" />
          {SECTIONS.map(({ nav, icon: Icon }) => (
            <button key={nav} role="menuitem" className={activeNav === nav ? 'active' : ''} onClick={() => go(nav)}>
              <Icon size={14} /> <span>{nav}</span> {activeNav === nav && <Check size={13} className="menu-check" />}
            </button>
          ))}
        </div>
      )}
    </div>

    <GlobalSearch requests={requests} collections={collections} onOpenRequest={onOpenRequest} />
    <EnvironmentSelector environments={environments} onRefresh={onRefreshEnvironments} onNavigateToEnvironments={() => onNavigate('Environments')} />
    <div className="top-actions">
      {showAIToggle && (
        <button type="button" className="ai-toggle quiet-button" title={aiOpen ? 'Close AI assistant' : 'Open AI assistant'} aria-label={aiOpen ? 'Close AI assistant' : 'Open AI assistant'} aria-pressed={aiOpen} onClick={onToggleAI}><Bot size={17}/></button>
      )}
      <button className="theme-toggle" title={lightTheme ? 'Dark theme' : 'Light theme'} aria-label="Toggle theme" onClick={onToggleTheme}>{lightTheme ? '☾' : '☀'}</button>
      <button className="logout-button" onClick={onLogout}>Log out</button>
      <button className="icon-button" title="History" aria-label="Open history" onClick={() => onNavigate('History')}><Clock3 size={16}/></button>
      <div className="menu-anchor" ref={profileRef}>
        <button className="profile-menu" aria-label="Open profile menu" aria-expanded={menu === 'profile'} onClick={() => setMenu(m => m === 'profile' ? null : 'profile')}>{initial} ▾</button>
        {menu === 'profile' && (
          <div className="top-menu profile-menu-pop" role="menu">
            {account}
            <div className="menu-sep" />
            <button role="menuitem" onClick={() => go('Settings:account')}><UserRound size={14} /> <span>Account</span></button>
            <button role="menuitem" onClick={() => go('Settings:general')}><Settings size={14} /> <span>Preferences</span></button>
            <button role="menuitem" onClick={() => go('Settings:data')}><Download size={14} /> <span>Data and export</span></button>
            <button role="menuitem" onClick={() => go('Settings:shortcuts')}><Keyboard size={14} /> <span>Keyboard shortcuts</span></button>
            <div className="menu-sep" />
            <button role="menuitem" className="danger" onClick={() => { close(); onLogout() }}><LogOut size={14} /> <span>Log out</span></button>
          </div>
        )}
      </div>
    </div>
  </header>
}
