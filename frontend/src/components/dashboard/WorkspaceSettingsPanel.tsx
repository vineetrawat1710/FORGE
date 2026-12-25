import { Activity, Copy, Info, Mail, UserPlus, Users } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { api } from '../../api'
import type { WorkspaceActivity, WorkspaceDetail, WorkspaceRole } from '../../types/api'
import { InviteDialog, ROLE_HINT, ROLE_LABEL, inviteLink, notify, useWorkspace } from '../../workspaces'
import { confirmDialog } from './ConfirmDialog'

type Section = 'overview' | 'members' | 'invites' | 'activity'

const WHAT: Record<string, string> = { collection: 'collection', request: 'request', folder: 'folder', environment: 'environment', mock: 'mock server', member: '', workspace: 'workspace', example: 'example' }

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`
  return new Date(iso).toLocaleDateString()
}

function sentence(a: WorkspaceActivity) {
  const who = a.username || 'A former member'
  if (a.target_type === 'member') {
    if (a.action === 'joined') return <><b>{who}</b> joined{a.detail ? ` as ${a.detail}` : ''}</>
    if (a.action === 'left') return <><b>{who}</b> left the workspace</>
    if (a.action === 'removed') return <><b>{who}</b> removed <b>{a.target_name}</b></>
    if (a.action === 'invited') return <><b>{who}</b> invited <b>{a.target_name}</b>{a.detail ? ` as ${a.detail}` : ''}</>
    if (a.action === 'role') return <><b>{who}</b> changed the role of <b>{a.target_name}</b>{a.detail ? `: ${a.detail}` : ''}</>
  }
  const what = WHAT[a.target_type] ?? a.target_type
  return <><b>{who}</b> {a.action} {what} <b>{a.target_name}</b>{a.detail ? <span className="ws-act-detail"> · {a.detail}</span> : null}</>
}

export function WorkspaceSettingsPanel({ initialSection = 'overview', onLeft }: { initialSection?: Section; onLeft: () => void }) {
  const ws = useWorkspace()
  const current = ws.current
  const [section, setSection] = useState<Section>(initialSection)
  const [detail, setDetail] = useState<WorkspaceDetail | null>(null)
  const [activity, setActivity] = useState<WorkspaceActivity[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [inviting, setInviting] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [deleteName, setDeleteName] = useState('')
  const admin = current?.role === 'admin'

  const load = useCallback(async () => {
    if (!current || current.is_personal) return
    try {
      const d = await api.workspaces.get(current.id)
      setDetail(d); setName(d.name); setDescription(d.description || '')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the workspace.') }
  }, [current])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (section !== 'activity' || !current || current.is_personal) return
    api.workspaces.activity(current.id, 150).then(setActivity, e => setError(e instanceof Error ? e.message : 'Could not load activity.'))
  }, [section, current])

  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key); setError('')
    try { await work() } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.') } finally { setBusy('') }
  }

  if (!current || current.is_personal) return <section className="settings-panel">
    <header className="settings-head"><h1>Workspace</h1><p>Your personal workspace is only yours. Create a team workspace from the workspace menu to share collections and environments.</p></header>
  </section>

  const sections: { key: Section; label: string; icon: typeof Info; count?: number }[] = [
    { key: 'overview', label: 'Overview', icon: Info },
    { key: 'members', label: 'Members', icon: Users, count: detail?.members.length },
    ...(admin ? [{ key: 'invites' as Section, label: 'Pending invites', icon: Mail, count: detail?.invites.length }] : []),
    { key: 'activity', label: 'Activity', icon: Activity },
  ]
  const counts = detail?.counts || {}
  const countLine = [['collections', 'collection'], ['requests', 'request'], ['environments', 'environment'], ['mocks', 'mock server']]
    .filter(([k]) => counts[k] !== undefined).map(([k, word]) => `${counts[k]} ${word}${counts[k] === 1 ? '' : 's'}`).join(' · ')

  return <section className="settings-panel ws-settings">
    <header className="settings-head ws-head">
      <div><h1>{current.name}</h1><p>Team workspace · you are {ROLE_LABEL[current.role].toLowerCase()}{countLine ? ` · ${countLine}` : ''}</p></div>
      {admin && <button className="primary-button" onClick={() => setInviting(true)}><UserPlus size={15} /> Invite people</button>}
    </header>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Workspace sections">
        {sections.map(({ key, label, icon: Icon, count }) => <button key={key} className={section === key ? 'active' : ''} onClick={() => setSection(key)}><Icon size={15} />{label}{count ? <small className="ws-count">{count}</small> : null}</button>)}
      </nav>
      <div className="settings-body">
        {error && <p className="settings-notice error" role="alert">{error}</p>}

        {section === 'overview' && <>
          <h2>Overview</h2>
          {admin ? <form className="settings-block" onSubmit={event => { event.preventDefault(); void run('rename', async () => { await api.workspaces.update(current.id, { name: name.trim(), description: description.trim() || null }); await ws.reload(); await load(); notify('Workspace saved.') }) }}>
            <div className="settings-fields ws-two">
              <label>Name<input className="settings-input" maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
              <label>Description<input className="settings-input" maxLength={255} value={description} placeholder="What the team works on" onChange={e => setDescription(e.target.value)} /></label>
            </div>
            <button className="outline-button" disabled={busy === 'rename' || !name.trim() || (name.trim() === detail?.name && (description.trim() || null) === (detail?.description || null))}>Save</button>
          </form> : <div className="settings-block"><p>{detail?.description || 'No description.'} Only admins can rename the workspace.</p></div>}
          <div className="settings-block">
            <h3>What members share</h3>
            <p>Collections, folders, requests, examples, environments and mock servers. Each person keeps their own history, cookies, globals, AI chats and active environment.</p>
          </div>
          <div className="settings-block">
            <div className="settings-row"><div><strong>Leave workspace</strong><span>You lose access to its collections. What you made stays for the team.</span></div>
              <div className="settings-control"><button className="danger-button" disabled={busy === 'leave'} onClick={async () => {
                if (!await confirmDialog({ title: `Leave ${current.name}?`, message: 'You will need a new invite to come back.', confirmLabel: 'Leave', danger: true })) return
                void run('leave', async () => { await api.workspaces.leave(current.id); onLeft() })
              }}>Leave</button></div></div>
          </div>
          {admin && <form className="settings-block settings-danger" onSubmit={event => {
            event.preventDefault()
            if (deleteName.trim() !== current.name) { setError(`Type ${current.name} to confirm.`); return }
            void run('delete', async () => { await api.workspaces.remove(current.id); onLeft() })
          }}>
            <h3>Delete workspace</h3>
            <p>Deletes its collections, requests, environments and mock servers for every member. This can’t be undone. Move anything you want to keep to another workspace first.</p>
            <div className="settings-inline">
              <input className="settings-input" placeholder={`Type ${current.name} to confirm`} value={deleteName} onChange={e => setDeleteName(e.target.value)} aria-label="Workspace name to confirm" />
              <button className="danger-button" disabled={busy === 'delete' || deleteName.trim() !== current.name}>Delete workspace</button>
            </div>
          </form>}
        </>}

        {section === 'members' && <>
          <h2>Members</h2>
          <p className="settings-intro">{admin ? 'Change what each person can do. A workspace always keeps at least one admin.' : 'Only admins can change roles or invite people.'}</p>
          <ul className="ws-members">
            {(detail?.members || []).map(m => <li key={m.user_id}>
              <span className="menu-avatar">{(m.username || m.email).charAt(0).toUpperCase()}</span>
              <div className="ws-member-name"><strong>{m.username}{m.is_you ? <em> (you)</em> : null}</strong><span>{m.email} · joined {ago(m.joined_at)}</span></div>
              {admin ? <select className="settings-input ws-role-select" value={m.role} disabled={busy === `role-${m.user_id}`} aria-label={`Role of ${m.username}`} title={ROLE_HINT[m.role]}
                onChange={e => { const role = e.target.value as WorkspaceRole; void run(`role-${m.user_id}`, async () => { await api.workspaces.setRole(current.id, m.user_id, role); await load(); if (m.is_you) await ws.reload() }) }}>
                {(['admin', 'editor', 'viewer'] as WorkspaceRole[]).map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select> : <span className="ws-role-pill">{ROLE_LABEL[m.role]}</span>}
              {admin && !m.is_you && <button className="quiet-button ws-remove" disabled={busy === `remove-${m.user_id}`} onClick={async () => {
                if (!await confirmDialog({ title: `Remove ${m.username}?`, message: `They lose access to ${current.name}. What they made stays.`, confirmLabel: 'Remove', danger: true })) return
                void run(`remove-${m.user_id}`, async () => { await api.workspaces.removeMember(current.id, m.user_id); await load(); await ws.reload() })
              }}>Remove</button>}
            </li>)}
          </ul>
          <div className="ws-role-legend">{(['admin', 'editor', 'viewer'] as WorkspaceRole[]).map(r => <span key={r}><b>{ROLE_LABEL[r]}</b> {ROLE_HINT[r].toLowerCase()}</span>)}</div>
        </>}

        {section === 'invites' && admin && <>
          <h2>Pending invites</h2>
          <p className="settings-intro">Links are shown once, when you make them. Lost one? Make a new link: the old one stops working.</p>
          {detail?.invites.length ? <ul className="ws-members">
            {detail.invites.map(i => <li key={i.id}>
              <span className="menu-avatar ws-avatar-muted"><Mail size={13} /></span>
              <div className="ws-member-name"><strong>{i.email}</strong><span>{ROLE_LABEL[i.role]} · {i.invited_by ? `invited by ${i.invited_by} · ` : ''}{i.expired ? 'expired' : `expires ${new Date(i.expires_at).toLocaleDateString()}`}</span></div>
              <button className="outline-button" disabled={busy === `link-${i.id}`} onClick={() => void run(`link-${i.id}`, async () => {
                const fresh = await api.workspaces.invite(current.id, i.email, i.role)
                await navigator.clipboard?.writeText(inviteLink(fresh.token)).catch(() => undefined)
                notify(`New invite link for ${i.email} copied.`)
                await load()
              })}><Copy size={13} /> New link</button>
              <button className="quiet-button ws-remove" disabled={busy === `revoke-${i.id}`} onClick={() => void run(`revoke-${i.id}`, async () => { await api.workspaces.revokeInvite(current.id, i.id); await load() })}>Revoke</button>
            </li>)}
          </ul> : <p className="settings-empty">No pending invites. Use <b>Invite people</b> above.</p>}
        </>}

        {section === 'activity' && <>
          <h2>Activity</h2>
          <p className="settings-intro">Changes in the last 30 days. Edits by the same person within 10 minutes show as one line.</p>
          {activity === null ? <p className="settings-empty">Loading…</p> : activity.length === 0 ? <p className="settings-empty">Nothing has changed yet.</p>
            : <ul className="ws-activity">{activity.map(a => <li key={a.id}><span className="ws-act-text">{sentence(a)}</span><time dateTime={a.created_at} title={new Date(a.created_at).toLocaleString()}>{ago(a.created_at)}</time></li>)}</ul>}
        </>}
      </div>
    </div>
    {inviting && <InviteDialog workspace={current} onClose={() => setInviting(false)} onInvited={() => void load()} />}
  </section>
}
