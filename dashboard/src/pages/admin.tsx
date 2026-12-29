import { useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { api, get, type Admin, type Role } from '../api';
import { ago, Confirm, dateTime, Dialog, Load, Page, useDevices, useMe } from '../ui';

const ROLES: [Role, string][] = [['owner', 'Owner: everything, plus team, audit log and deletion'], ['admin', 'Admin: devices, gallery, location and typed text'], ['viewer', 'Viewer: device status, app usage and alerts only']];
type Member = Admin & { disabled: boolean; lastLoginAt: string | null };

export function Team() {
  const me = useMe(), qc = useQueryClient();
  const q = useQuery({ queryKey: ['users'], queryFn: () => get<Member[]>('/users') });
  const [adding, setAdding] = useState(false), [gone, setGone] = useState<Member | null>(null), [err, setErr] = useState('');
  const reload = () => qc.invalidateQueries({ queryKey: ['users'] });
  const patch = (id: string, b: object) => api('PATCH', `/users/${id}`, b).then(() => { setErr(''); reload(); }, (e) => setErr(e.message));
  return (
    <Page title="Team" actions={<button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={18} aria-hidden />Add person</button>}>
      {err && <p role="alert" className="mb-4 text-bad">{err}</p>}
      <Load q={q}><ul className="card divide-y divide-line">
        {q.data?.map((u) => <li key={u.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
          <span className="min-w-48 flex-1"><b className="font-semibold">{u.name}</b>{u.id === me.id && ' (you)'}{u.disabled && <span className="text-bad"> Disabled</span>}
            <span className="block text-sm text-muted">{u.email}, last sign-in {ago(u.lastLoginAt)}</span></span>
          {u.id === me.id ? <span className="capitalize text-muted">{u.role}</span> : <>
            <label><span className="sr-only">Role of {u.name}</span><select className="field w-auto" value={u.role} onChange={(e) => patch(u.id, { role: e.target.value })}>{ROLES.map(([r]) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}</select></label>
            <button className="btn" onClick={() => patch(u.id, { disabled: !u.disabled })}>{u.disabled ? 'Enable' : 'Disable'}</button>
            <button className="btn btn-danger" onClick={() => setGone(u)}>Delete</button></>}
        </li>)}
      </ul></Load>
      <ul className="mt-4 text-muted">{ROLES.map(([r, t]) => <li key={r}>{t}</li>)}</ul>
      {adding && <Dialog title="Add person" onClose={() => setAdding(false)}><MemberForm onDone={() => { setAdding(false); reload(); }} /></Dialog>}
      {gone && <Confirm title={`Delete ${gone.name}?`} body="They are signed out at once and lose access. Their past actions stay in the audit log." action="Delete account"
        onYes={async () => { await api('DELETE', `/users/${gone.id}`); reload(); }} onClose={() => setGone(null)} />}
    </Page>
  );
}
function MemberForm({ onDone }: { onDone: () => void }) {
  const [err, setErr] = useState('');
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try { await api('POST', '/users', Object.fromEntries(new FormData(e.currentTarget))); onDone(); } catch (x: any) { setErr(x.message); }
  };
  return <form onSubmit={submit} className="grid gap-4">
    <label className="font-medium">Name<input name="name" required maxLength={100} className="field mt-1.5" /></label>
    <label className="font-medium">Email<input name="email" type="email" required className="field mt-1.5" /></label>
    <label className="font-medium">Role<select name="role" defaultValue="viewer" className="field mt-1.5">{ROLES.map(([r, t]) => <option key={r} value={r}>{t}</option>)}</select></label>
    <label className="font-medium">First password (at least 12 characters)<input name="password" type="password" minLength={12} required autoComplete="new-password" className="field mt-1.5" /></label>
    {err && <p role="alert" className="text-bad">{err}</p>}<button className="btn btn-primary">Add person</button></form>;
}

const ACTION: Record<string, string> = {
  'login.success': 'Signed in', 'login.failed': 'Failed sign-in', 'password.changed': 'Changed password', 'user.created': 'Added a person', 'user.updated': 'Changed a person’s access',
  'owner.created': 'Created the owner account',
  'user.deleted': 'Deleted a person', 'device.registered': 'Registered a device', 'device.updated': 'Changed device settings', 'device.sync_requested': 'Requested a sync', 'device.deleted': 'Removed a device',
  'device.unregistered': 'Unregistered from the phone', 'consent.granted': 'Agreed to monitoring', 'consent.changed': 'Changed consent', 'consent.withdrawn': 'Withdrew consent', 'data.deleted': 'Deleted data',
  'text.viewed': 'Viewed typed text', 'location.viewed': 'Viewed location', 'gallery.viewed': 'Viewed gallery', 'media.opened': 'Opened a photo or video', 'media.deleted': 'Deleted a photo or video',
  'enrollment.created': 'Created a registration code', 'enrollment.cancelled': 'Cancelled a registration code',
};
type Log = { id: number; actor: string; action: string; deviceId: string | null; detail: Record<string, unknown>; ip: string | null; at: string };
export function Audit() {
  const devices = useDevices();
  const q = useInfiniteQuery({
    queryKey: ['audit'], initialPageParam: 0, staleTime: 0,
    queryFn: ({ pageParam }) => get<Log[]>(`/audit?limit=100${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (l) => (l.length === 100 ? l[99].id : undefined),
  });
  const name = (id: string) => devices.data?.find((d) => d.id === id)?.name || 'a removed device';
  const detail = (l: Log) => Object.entries(l.detail).filter(([k]) => k !== 'media').map(([k, v]) => `${k}: ${v}`).join(', ');
  return (
    <Page title="Audit log">
      <p className="mb-4 text-muted">Who did what, and when. Entries cannot be edited or deleted. Repeat views within 10 minutes are logged once.</p>
      <Load q={q}><ul className="card divide-y divide-line">
        {q.data?.pages.flat().map((l) => <li key={l.id} className="grid gap-x-4 px-5 py-2.5 md:grid-cols-[13rem_1fr_auto]">
          <time dateTime={l.at} className="num text-muted">{dateTime(l.at)}</time>
          <span><span className="font-medium">{ACTION[l.action] || l.action}</span>{l.deviceId && ` on ${name(l.deviceId)}`}{detail(l) && <span className="block text-sm text-muted">{detail(l)}</span>}</span>
          <span className="text-sm text-muted md:text-right">{l.actor}{l.ip && <span className="num block">{l.ip}</span>}</span></li>)}
      </ul>{q.hasNextPage && <button className="btn mt-4" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Show older entries</button>}</Load>
    </Page>
  );
}

export function Account() {
  const me = useMe();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    try { await api('POST', '/auth/password', Object.fromEntries(new FormData(form))); form.reset(); setMsg({ ok: true, text: 'Password changed. Other sessions were signed out.' }); } catch (x: any) { setMsg({ ok: false, text: x.message }); }
  };
  return (
    <Page title="Your account">
      <p className="mb-5 text-muted">{me.email}, <span className="capitalize">{me.role}</span></p>
      <form onSubmit={submit} className="card grid max-w-md gap-4 p-5">
        <h2 className="text-lg font-semibold">Change password</h2>
        <label className="font-medium">Current password<input name="current" type="password" required autoComplete="current-password" className="field mt-1.5" /></label>
        <label className="font-medium">New password (at least 12 characters)<input name="next" type="password" minLength={12} required autoComplete="new-password" className="field mt-1.5" /></label>
        {msg && <p role="status" className={msg.ok ? 'text-good' : 'text-bad'}>{msg.text}</p>}
        <button className="btn btn-primary">Change password</button></form>
    </Page>
  );
}
