import { AlertTriangle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

export type ConfirmOptions = {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void }

let show: ((pending: Pending) => void) | null = null

/** In-app replacement for window.confirm. Resolves true when the user confirms.
 *  Requires <ConfirmHost /> to be mounted once (DashboardConnected does this). */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise(resolve => {
    if (!show) { resolve(window.confirm(options.message ? `${options.title}\n\n${options.message}` : options.title)); return }
    show({ ...options, resolve })
  })
}

export function ConfirmHost() {
  const [pending, setPending] = useState<Pending | null>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    show = next => setPending(current => { current?.resolve(false); return next })
    return () => { show = null }
  }, [])

  useEffect(() => {
    if (!pending) return
    confirmRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(false) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pending])

  const finish = (ok: boolean) => {
    setPending(current => { current?.resolve(ok); return null })
  }

  if (!pending) return null
  const danger = pending.danger ?? true
  return (
    <div className="confirm-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) finish(false) }}>
      <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-message">
        <div className="confirm-head">
          {danger && <span className="confirm-icon"><AlertTriangle size={16} /></span>}
          <h3 id="confirm-title">{pending.title}</h3>
        </div>
        {pending.message && <p id="confirm-message">{pending.message}</p>}
        <div className="confirm-actions">
          <button type="button" className="confirm-cancel" onClick={() => finish(false)}>{pending.cancelLabel || 'Cancel'}</button>
          <button type="button" ref={confirmRef} className={danger ? 'confirm-ok danger' : 'confirm-ok'} onClick={() => finish(true)}>
            {pending.confirmLabel || (danger ? 'Delete' : 'Confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
