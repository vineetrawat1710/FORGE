import { useEffect, useRef, useState } from 'react'
import { Bell } from 'lucide-react'
import { api } from '../../api'
import type { NotificationItem } from '../../types/api'
import { ago } from './RunViews'

/** Monitor alerts (and other workspace news): polled every minute while the page is open. */
export function NotificationBell({ onOpen }: { onOpen: (item: NotificationItem) => void }) {
  const [items, setItems] = useState<NotificationItem[]>([])
  const [unread, setUnread] = useState(0)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  const load = () => api.notifications.list().then(r => { setItems(r.items); setUnread(r.unread) }).catch(() => { /* quiet */ })
  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load() }, 60000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [open])

  return (
    <div className="menu-anchor" ref={ref}>
      <button type="button" className="icon-button bell-button" title="Notifications" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} aria-expanded={open}
        onClick={() => { setOpen(o => !o); if (!open) void load() }}>
        <Bell size={16} />
        {unread > 0 && <span className="bell-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="top-menu bell-pop" role="menu">
          <div className="bell-head">
            <strong>Notifications</strong>
            {unread > 0 && <button type="button" onClick={async () => { await api.notifications.read().catch(() => undefined); void load() }}>Mark all read</button>}
          </div>
          {!items.length ? (
            <p className="bell-empty">Nothing yet. Monitor alerts show up here: when a scheduled run fails, and when it recovers.</p>
          ) : (
            <ul>
              {items.map(n => (
                <li key={n.id}>
                  <button type="button" className={n.read ? '' : 'unread'} onClick={async () => {
                    setOpen(false)
                    if (!n.read) { await api.notifications.read(n.id).catch(() => undefined); void load() }
                    onOpen(n)
                  }}>
                    <span className={`bell-dot k-${n.kind}`} aria-hidden="true" />
                    <span className="bell-text">
                      <b>{n.title}</b>
                      {n.body && <small>{n.body}</small>}
                      <em>{[n.workspace_name, ago(n.created_at)].filter(Boolean).join(' · ')}</em>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
