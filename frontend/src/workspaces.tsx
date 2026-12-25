// Workspaces and teams: which workspace the app shows, who is in it, and the small dialogs around it
// (create, invite, join, move or copy to another workspace).
import { Check, Copy, Link2, Plus, UserPlus, Users, UserRound, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, currentWorkspaceId, setCurrentWorkspaceId } from './api'
import type { InvitePreview, MyInvite, WorkspaceMember, WorkspaceRole, WorkspaceSummary } from './types/api'

const PENDING_INVITE = 'forge_pending_invite'
const OPEN_INVITE_AFTER_SWITCH = 'forge_open_invite'
const LAST_NAME = 'forge_workspace_name'
/** The open workspace's name while the list is still loading (right after a switch). */
export const rememberedWorkspaceName = () => { try { return localStorage.getItem(LAST_NAME) || '' } catch { return '' } }

export const ROLE_LABEL: Record<WorkspaceRole, string> = { admin: 'Admin', editor: 'Editor', viewer: 'Viewer' }
export const ROLE_HINT: Record<WorkspaceRole, string> = {
  admin: 'Can change everything and manage members',
  editor: 'Can create, edit and delete requests, collections and environments',
  viewer: 'Can open, send and run requests, but not change them',
}

// Read outside React too (the request editor checks it before saving)
let editable = true
let personalId = ''
let currentName = 'this workspace'
export const canEditWorkspace = () => editable
export const personalWorkspaceId = () => personalId
export const currentWorkspaceName = () => currentName

/** An invite link (`/?invite=TOKEN`) is kept until the user is signed in and the workspace has opened. */
export function rememberInviteFromUrl() {
  const params = new URLSearchParams(window.location.search)
  const token = params.get('invite')
  if (!token) return
  localStorage.setItem(PENDING_INVITE, token)
  params.delete('invite')
  const rest = params.toString()
  history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`)
}
export const hasPendingInvite = () => !!localStorage.getItem(PENDING_INVITE)
export const inviteLink = (token: string) => `${window.location.origin}/?invite=${encodeURIComponent(token)}`

export type WorkspaceState = {
  workspaces: WorkspaceSummary[]
  current: WorkspaceSummary | null
  members: WorkspaceMember[]
  invites: MyInvite[]
  canEdit: boolean
  isTeam: boolean
  reload: () => Promise<void>
  switchTo: (id: string, then?: 'invite') => void
  nameOf: (userId?: string | null) => string | null
}

const Ctx = createContext<WorkspaceState | null>(null)
export const WorkspaceProvider = ({ value, children }: { value: WorkspaceState; children: ReactNode }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>
export function useWorkspace(): WorkspaceState {
  const value = useContext(Ctx)
  if (!value) throw new Error('useWorkspace needs a WorkspaceProvider')
  return value
}
export const useOptionalWorkspace = () => useContext(Ctx)

/** The dashboard's workspace state. `onSwitch` reopens the dashboard for another workspace. */
export function useWorkspaceState(onSwitch: (id: string) => void): WorkspaceState {
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([])
  const [current, setCurrent] = useState<WorkspaceSummary | null>(null)
  const [members, setMembers] = useState<WorkspaceMember[]>([])
  const [invites, setInvites] = useState<MyInvite[]>([])

  const reload = useCallback(async () => {
    try {
      const list = await api.workspaces.list()
      const stored = currentWorkspaceId()
      const cur = list.find(w => w.id === stored) || list.find(w => w.is_personal) || list[0] || null
      // the server already answered for the personal workspace when the stored one is gone (left, removed, deleted)
      if (cur && cur.id !== stored) setCurrentWorkspaceId(cur.id)
      editable = cur ? cur.role !== 'viewer' : true
      personalId = list.find(w => w.is_personal)?.id || ''
      currentName = cur?.name || 'this workspace'
      if (cur) try { localStorage.setItem(LAST_NAME, cur.name) } catch { /* blocked */ }
      setWorkspaces(list)
      setCurrent(cur)
      setMembers(cur && !cur.is_personal ? (await api.workspaces.get(cur.id)).members : [])
    } catch { /* the rest of the app still works in the personal workspace */ }
    try { setInvites(await api.workspaces.myInvites()) } catch { setInvites([]) }
  }, [])

  useEffect(() => { void reload() }, [reload])

  const switchTo = useCallback((id: string, then?: 'invite') => {
    if (then === 'invite') localStorage.setItem(OPEN_INVITE_AFTER_SWITCH, '1')
    setCurrentWorkspaceId(id)
    const next = workspaces.find(w => w.id === id)
    if (next) try { localStorage.setItem(LAST_NAME, next.name) } catch { /* blocked */ }
    onSwitch(id)
  }, [onSwitch, workspaces])

  const nameOf = useCallback((userId?: string | null) => {
    if (!userId) return null
    const m = members.find(x => x.user_id === userId)
    return m ? (m.is_you ? 'you' : m.username) : 'a former member'
  }, [members])

  return { workspaces, current, members, invites, canEdit: current ? current.role !== 'viewer' : true, isTeam: !!current && !current.is_personal, reload, switchTo, nameOf }
}

/** Opens the invite dialog once after "Invite people" made a new team workspace and switched to it. */
export function takeOpenInviteFlag(): boolean {
  const flag = localStorage.getItem(OPEN_INVITE_AFTER_SWITCH) === '1'
  localStorage.removeItem(OPEN_INVITE_AFTER_SWITCH)
  return flag
}

// ------------------------------------------------------------------ small notice (bottom of the screen)

let pushNotice: ((text: string) => void) | null = null
export const notify = (text: string) => pushNotice?.(text)
export function NoticeHost() {
  const [text, setText] = useState('')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    pushNotice = next => { setText(next); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setText(''), 5000) }
    return () => { pushNotice = null; window.clearTimeout(timer.current) }
  }, [])
  if (!text) return null
  return <div className="ws-notice" role="status"><span>{text}</span><button aria-label="Dismiss" onClick={() => setText('')}><X size={13} /></button></div>
}

// ------------------------------------------------------------------ dialogs

function Dialog({ title, subtitle, onClose, children, footer, wide }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return <div className="modal-backdrop code-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className={`code-modal ws-dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}>
      <header>
        <div><strong>{title}</strong>{subtitle && <span className="ws-sub">{subtitle}</span>}</div>
        <button className="icon-button" aria-label="Close" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="ws-dialog-body">{children}</div>
      {footer && <footer className="ws-dialog-footer">{footer}</footer>}
    </div>
  </div>
}

export function CreateWorkspaceDialog({ forInvite, onClose, onCreated }: { forInvite?: boolean; onClose: () => void; onCreated: (ws: WorkspaceSummary) => void }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!name.trim()) { setError('Give the workspace a name.'); return }
    setBusy(true); setError('')
    try { onCreated(await api.workspaces.create({ name: name.trim(), description: description.trim() || null })) }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not create the workspace.'); setBusy(false) }
  }
  return <Dialog title="Create workspace" subtitle={forInvite ? 'People join a team workspace. Name it, then invite them.' : 'A shared place for a team’s collections, environments and mocks.'} onClose={onClose}
    footer={<>{error ? <span className="ws-error" role="alert">{error}</span> : <span />}<div><button className="outline-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy} onClick={() => void submit()}>{busy ? 'Creating…' : forInvite ? 'Create and invite' : 'Create workspace'}</button></div></>}>
    <form onSubmit={event => { event.preventDefault(); void submit() }}>
      <label className="ws-field">Name<input autoFocus className="settings-input" maxLength={120} value={name} placeholder="Payments team" onChange={e => setName(e.target.value)} /></label>
      <label className="ws-field">Description <small>optional</small><input className="settings-input" maxLength={255} value={description} placeholder="What the team works on" onChange={e => setDescription(e.target.value)} /></label>
      <p className="ws-note">You will be its admin. Your personal workspace stays private: move or copy collections here when you want to share them.</p>
    </form>
  </Dialog>
}

export function InviteDialog({ workspace, onClose, onInvited }: { workspace: WorkspaceSummary; onClose: () => void; onInvited?: () => void }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<WorkspaceRole>('editor')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<{ email: string; link: string; emailed: boolean } | null>(null)
  const [copied, setCopied] = useState(false)
  const submit = async () => {
    if (!email.trim()) { setError('Enter their email.'); return }
    setBusy(true); setError('')
    try {
      const invite = await api.workspaces.invite(workspace.id, email.trim(), role)
      const link = inviteLink(invite.token)
      setMade({ email: invite.email, link, emailed: !!invite.emailed })
      void navigator.clipboard?.writeText(link).then(() => setCopied(true), () => setCopied(false))
      onInvited?.()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create the invite.') }
    finally { setBusy(false) }
  }
  const again = () => { setMade(null); setEmail(''); setCopied(false) }
  return <Dialog title={`Invite people to ${workspace.name}`} subtitle="They get the role you pick. You can change it later in workspace settings." onClose={onClose}
    footer={made
      ? <><span /><div><button className="outline-button" onClick={again}>Invite someone else</button><button className="primary-button" onClick={onClose}>Done</button></div></>
      : <>{error ? <span className="ws-error" role="alert">{error}</span> : <span />}<div><button className="outline-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy} onClick={() => void submit()}>{busy ? 'Creating link…' : 'Create invite link'}</button></div></>}>
    {made ? <div className="ws-made">
      <div className="ws-made-head">
        <span className="ws-made-mark" aria-hidden="true"><Check size={14} /></span>
        <div>
          <strong>{made.emailed ? 'Invite emailed' : 'Invite ready'}</strong>
          <span>{made.emailed ? 'Sent to' : 'For'} <b>{made.email}</b> · {ROLE_LABEL[role]}</span>
        </div>
      </div>
      <div className="ws-made-link">
        <span className="ws-made-label">{made.emailed ? 'You can also share the link yourself' : copied ? 'Link copied: paste it in chat or email' : 'Send them this link'}</span>
        <div className="ws-link"><Link2 size={14} /><input readOnly value={made.link} onFocus={e => e.currentTarget.select()} aria-label="Invite link" />
          <button className="outline-button" onClick={() => void navigator.clipboard?.writeText(made.link).then(() => setCopied(true))}>{copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}</button></div>
      </div>
      <p className="ws-note">Works for 7 days, only for this email address. If they already have a Forge account, the invite also shows up when they open Forge.</p>
    </div> : <form onSubmit={event => { event.preventDefault(); void submit() }}>
      <label className="ws-field">Email<input autoFocus className="settings-input" type="email" value={email} placeholder="teammate@company.com" onChange={e => setEmail(e.target.value)} /></label>
      <div className="ws-field">Role
        <div className="ws-roles">{(['editor', 'viewer', 'admin'] as WorkspaceRole[]).map(r => <label key={r} className={role === r ? 'active' : ''}>
          <input type="radio" name="invite-role" checked={role === r} onChange={() => setRole(r)} />
          <strong>{ROLE_LABEL[r]}</strong><span>{ROLE_HINT[r]}</span>
        </label>)}</div>
      </div>
    </form>}
  </Dialog>
}

/** "Join Acme API?" for an invite link opened in this browser. */
export function JoinFromLink({ onJoined }: { onJoined: (ws: WorkspaceSummary) => void }) {
  const [token] = useState(() => localStorage.getItem(PENDING_INVITE))
  const [preview, setPreview] = useState<InvitePreview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(!!token)
  useEffect(() => {
    if (!token) return
    api.workspaces.preview(token).then(setPreview, e => setError(e instanceof Error ? e.message : 'This invite link does not work.'))
  }, [token])
  const close = () => { localStorage.removeItem(PENDING_INVITE); setOpen(false) }
  if (!open || !token) return null
  const join = async () => {
    setBusy(true); setError('')
    try { const ws = await api.workspaces.acceptLink(token); localStorage.removeItem(PENDING_INVITE); onJoined(ws) }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not join.'); setBusy(false) }
  }
  const blocked = !!preview && !preview.email_matches
  return <Dialog title={preview ? `Join ${preview.workspace_name}?` : error ? 'Invite link' : 'Opening invite…'} onClose={close}
    footer={<>{error && preview ? <span className="ws-error" role="alert">{error}</span> : <span />}<div>
      <button className="outline-button" onClick={close}>{preview && !blocked ? 'Not now' : 'Close'}</button>
      {preview && !blocked && <button className="primary-button" disabled={busy} onClick={() => void join()}>{busy ? 'Joining…' : preview.already_member ? 'Open workspace' : 'Join workspace'}</button>}
    </div></>}>
    {!preview && error && <p className="ws-note">{error} Ask the person who sent it for a new link.</p>}
    {!preview && !error && <p className="ws-note">Checking the link…</p>}
    {preview && <>
      <p className="ws-lead">{preview.invited_by ? <><b>{preview.invited_by}</b> invited you</> : 'You were invited'} to <b>{preview.workspace_name}</b> as <b>{ROLE_LABEL[preview.role].toLowerCase()}</b>.</p>
      <p className="ws-note">{ROLE_HINT[preview.role]}. Your personal workspace stays private.</p>
      {blocked && <p className="ws-error">This invite is for {preview.email}, but you are signed in with another email. Sign in as {preview.email} to join, or ask for an invite to your own email.</p>}
    </>}
  </Dialog>
}

/** Invites waiting for this account (someone invited your email). */
export function InviteBanner({ invites, onJoined, onChanged }: { invites: MyInvite[]; onJoined: (ws: WorkspaceSummary) => void; onChanged: () => void }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  if (!invites.length) return null
  const invite = invites[0]
  const act = async (kind: 'join' | 'decline') => {
    setBusy(kind); setError('')
    try {
      if (kind === 'join') onJoined(await api.workspaces.accept(invite.id))
      else { await api.workspaces.decline(invite.id); onChanged() }
    } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.') }
    finally { setBusy('') }
  }
  return <div className="ws-banner" role="status">
    <Users size={15} />
    <span>{invite.invited_by ? <b>{invite.invited_by}</b> : 'Someone'} invited you to <b>{invite.workspace_name}</b> as {ROLE_LABEL[invite.role].toLowerCase()}.{invites.length > 1 ? ` (${invites.length - 1} more)` : ''}{error && <em> {error}</em>}</span>
    <button className="outline-button" disabled={!!busy} onClick={() => void act('decline')}>Decline</button>
    <button className="primary-button" disabled={!!busy} onClick={() => void act('join')}>{busy === 'join' ? 'Joining…' : 'Join'}</button>
  </div>
}

/** Move or copy a collection or environment to another workspace. */
export function MoveToWorkspaceDialog({ kind, item, mode, onClose, onDone }: { kind: 'collection' | 'environment'; item: { id: string; name: string }; mode: 'move' | 'copy'; onClose: () => void; onDone: (text: string) => void }) {
  const ws = useWorkspace()
  const targets = ws.workspaces.filter(w => w.id !== ws.current?.id)
  const [target, setTarget] = useState(targets.find(w => w.role !== 'viewer')?.id || '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = targets.find(w => w.id === target)
  const submit = async () => {
    if (!chosen) return
    setBusy(true); setError('')
    try {
      const result = kind === 'collection' ? await api.workspaces.moveCollection(item.id, chosen.id, mode) : await api.workspaces.moveEnvironment(item.id, chosen.id, mode)
      const renamed = result.name !== item.name ? ` as “${result.name}”` : ''
      onDone(mode === 'move' ? `Moved ${item.name} to ${chosen.name}${renamed}.` : `Copied ${item.name} to ${chosen.name}${renamed}.`)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not do that.'); setBusy(false) }
  }
  const verb = mode === 'move' ? 'Move' : 'Copy'
  return <Dialog title={`${verb} “${item.name}” to another workspace`} subtitle={mode === 'move'
      ? `It leaves ${ws.current?.name || 'this workspace'}${kind === 'collection' ? ' with its folders, requests, examples and mocks' : ''}.`
      : `${ws.current?.name || 'This workspace'} keeps the original.${kind === 'environment' && !ws.canEdit ? ' Secret values are left out of a viewer’s copy.' : ''}`} onClose={onClose}
    footer={<>{error ? <span className="ws-error" role="alert">{error}</span> : <span />}<div><button className="outline-button" onClick={onClose}>Cancel</button>
      <button className="primary-button" disabled={busy || !chosen || chosen.role === 'viewer'} onClick={() => void submit()}>{busy ? `${verb === 'Move' ? 'Moving' : 'Copying'}…` : `${verb} to ${chosen?.name || 'workspace'}`}</button></div></>}>
    {targets.length === 0 ? <p className="ws-note">You have no other workspace yet. Create a team workspace from the workspace menu first.</p>
      : <div className="ws-targets">{targets.map(w => <label key={w.id} className={`${target === w.id ? 'active' : ''} ${w.role === 'viewer' ? 'disabled' : ''}`}>
          <input type="radio" name="target" disabled={w.role === 'viewer'} checked={target === w.id} onChange={() => setTarget(w.id)} />
          {w.is_personal ? <UserRound size={15} /> : <Users size={15} />}
          <strong>{w.name}</strong>
          <span>{w.is_personal ? 'Only you' : w.role === 'viewer' ? 'You are a viewer here' : `${w.member_count} member${w.member_count === 1 ? '' : 's'} · ${ROLE_LABEL[w.role].toLowerCase()}`}</span>
        </label>)}</div>}
  </Dialog>
}

/** Fork a collection: a copy in a workspace you pick, which remembers its original (to compare, merge and pull). */
export function ForkDialog({ item, onClose, onDone }: { item: { id: string; name: string }; onClose: () => void; onDone: (fork: { collection_id: string; workspace_id: string; name: string }) => void }) {
  const ws = useWorkspace()
  const usable = ws.workspaces.filter(w => w.role !== 'viewer')
  const [target, setTarget] = useState((usable.find(w => w.is_personal) || usable[0])?.id || '')
  const [name, setName] = useState(item.name)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = ws.workspaces.find(w => w.id === target)
  const submit = async () => {
    if (!chosen) return
    setBusy(true); setError('')
    try { onDone(await api.collections.fork(item.id, { workspace_id: chosen.id, name: name.trim() || item.name })) }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not fork it.'); setBusy(false) }
  }
  return <Dialog title={`Fork “${item.name}”`} subtitle="Your own copy to change freely. Forge remembers the original, so you can compare, pull its updates and merge your changes back." onClose={onClose}
    footer={<>{error ? <span className="ws-error" role="alert">{error}</span> : <span />}<div><button className="outline-button" onClick={onClose}>Cancel</button>
      <button className="primary-button" disabled={busy || !chosen} onClick={() => void submit()}>{busy ? 'Forking…' : `Fork to ${chosen?.name || 'workspace'}`}</button></div></>}>
    <label className="ws-field">Name<input className="settings-input" value={name} maxLength={120} onChange={e => setName(e.target.value)} /></label>
    <p className="ws-note">Fork to</p>
    <div className="ws-targets">{ws.workspaces.map(w => <label key={w.id} className={`${target === w.id ? 'active' : ''} ${w.role === 'viewer' ? 'disabled' : ''}`}>
      <input type="radio" name="fork-target" disabled={w.role === 'viewer'} checked={target === w.id} onChange={() => setTarget(w.id)} />
      {w.is_personal ? <UserRound size={15} /> : <Users size={15} />}
      <strong>{w.name}{w.id === ws.current?.id ? ' (this workspace)' : ''}</strong>
      <span>{w.is_personal ? 'Only you' : w.role === 'viewer' ? 'You are a viewer here' : `${w.member_count} member${w.member_count === 1 ? '' : 's'} · ${ROLE_LABEL[w.role].toLowerCase()}`}</span>
    </label>)}</div>
  </Dialog>
}

/** The switcher's menu items (TopNavigation renders them inside its popover). */
export function WorkspaceMenuItems({ onPick, onCreate, onInvite, onSettings }: { onPick: (id: string) => void; onCreate: () => void; onInvite: () => void; onSettings: () => void }) {
  const ws = useWorkspace()
  const team = ws.workspaces.filter(w => !w.is_personal)
  const personal = ws.workspaces.find(w => w.is_personal)
  const item = (w: WorkspaceSummary) => <button key={w.id} role="menuitemradio" aria-checked={ws.current?.id === w.id} className={ws.current?.id === w.id ? 'active' : ''} onClick={() => onPick(w.id)}>
    {w.is_personal ? <UserRound size={14} /> : <Users size={14} />}<span>{w.name}</span>
    {!w.is_personal && <small className="ws-menu-role">{ROLE_LABEL[w.role]}</small>}
    {ws.current?.id === w.id && <Check size={13} className="menu-check" />}
  </button>
  return <>
    {personal && item(personal)}
    {team.length > 0 && <div className="menu-title">Team workspaces</div>}
    {team.map(item)}
    <div className="menu-sep" />
    <button role="menuitem" onClick={onCreate}><Plus size={14} /> <span>Create workspace</span></button>
    {(!ws.isTeam || ws.current?.role === 'admin') && <button role="menuitem" onClick={onInvite}><UserPlus size={14} /> <span>Invite people</span></button>}
    {ws.isTeam && <button role="menuitem" onClick={onSettings}><Users size={14} /> <span>Members and settings</span></button>}
  </>
}
