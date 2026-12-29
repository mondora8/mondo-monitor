import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BatteryCharging, BatteryMedium, Plus, RefreshCw } from 'lucide-react';
import { api, get, type Device, type Feature } from '../api';
import { ago, canManage, Confirm, dateTime, Dialog, Empty, Load, Monitoring, Online, Page, useDevices, useMe } from '../ui';

const Battery = ({ d }: { d: Device }) => d.battery == null ? <span className="text-muted">Unknown</span> : (
  <span className="num inline-flex items-center gap-1.5">
    {d.charging ? <BatteryCharging size={18} aria-label="Charging" /> : <BatteryMedium size={18} aria-hidden />}{d.battery}%
  </span>
);

function AddDevice({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [code, setCode] = useState<{ code: string; name: string; expiresAt: string } | null>(null);
  const [err, setErr] = useState('');
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      setCode(await api('POST', '/enrollments', { name: new FormData(e.currentTarget).get('name') }));
      qc.invalidateQueries({ queryKey: ['enrollments'] });
    } catch (x: any) { setErr(x.message); }
  };
  return (
    <Dialog title="Add a device" onClose={onClose}>
      {!code ? (
        <form onSubmit={submit}>
          <label className="block font-medium">Device name<input name="name" required maxLength={100} placeholder="Front desk phone" className="field mt-1.5" /></label>
          <p className="mt-3 text-muted">You will get a one-time code to enter in the Mondo Monitor app. The person using the phone decides what it shares.</p>
          {err && <p role="alert" className="mt-3 text-bad">{err}</p>}
          <button className="btn btn-primary mt-5 w-full">Create code</button>
        </form>
      ) : (
        <>
          <p>On <b>{code.name}</b>, open Mondo Monitor and enter:</p>
          <dl className="mt-4 grid gap-3">
            <div><dt className="text-muted">Server address</dt><dd className="select-all break-all font-medium">{location.origin}</dd></div>
            <div><dt className="text-muted">Registration code</dt><dd className="num select-all text-3xl font-semibold tracking-wider">{code.code}</dd></div>
          </dl>
          <p className="mt-4 text-muted">Works once, until {dateTime(code.expiresAt)}. It will not be shown again.</p>
          <button className="btn mt-5 w-full" onClick={onClose}>Done</button>
        </>
      )}
    </Dialog>
  );
}

export function DeviceList() {
  const q = useDevices(), me = useMe(), qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const pending = useQuery({ queryKey: ['enrollments'], enabled: canManage(me), queryFn: () => get<{ id: string; name: string; expiresAt: string }[]>('/enrollments') });
  const add = canManage(me) && <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={18} aria-hidden />Add device</button>;
  return (
    <Page title="Devices" actions={add}>
      <Load q={q}>
        {!q.data?.length ? <Empty title="No devices yet"><p>Add a device to get a registration code for the phone.</p></Empty> : (
          <div className="card overflow-hidden">
            <div className="hidden grid-cols-[2fr_1.1fr_1.6fr_1fr_1.1fr] gap-4 border-b border-line px-5 py-2.5 text-sm text-muted md:grid">
              <span>Device</span><span>Status</span><span>Monitoring</span><span>Battery</span><span>Last connection</span>
            </div>
            <ul className="divide-y divide-line">
              {q.data.map((d) => (
                <li key={d.id}>
                  <Link to={`/devices/${d.id}`} className="grid grid-cols-2 items-center gap-x-4 gap-y-1.5 px-5 py-3.5 hover:bg-soft md:grid-cols-[2fr_1.1fr_1.6fr_1fr_1.1fr]">
                    <span className="min-w-0 max-md:col-span-2"><span className="block truncate text-base font-semibold">{d.name}</span>
                      <span className="block truncate text-sm text-muted">{d.manufacturer} {d.model}, Android {d.androidVersion}</span></span>
                    <Online d={d} /><Monitoring d={d} /><Battery d={d} />
                    <span className="text-muted">{d.online ? 'Now' : ago(d.lastSeenAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Load>
      {!!pending.data?.length && (
        <section className="mt-8">
          <h2 className="mb-2 text-lg font-semibold">Waiting to register</h2>
          <ul className="card divide-y divide-line">
            {pending.data.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                <span>{p.name} <span className="text-muted">until {dateTime(p.expiresAt)}</span></span>
                <button className="btn" onClick={async () => { await api('DELETE', `/enrollments/${p.id}`); qc.invalidateQueries({ queryKey: ['enrollments'] }); }}>Cancel code</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {adding && <AddDevice onClose={() => setAdding(false)} />}
    </Page>
  );
}

const FEATURES: [Feature, string][] = [['activity', 'App activity'], ['text', 'Typed text'], ['gallery', 'Gallery'], ['location', 'Location']];
const INTERVALS = [[60, '1 minute'], [300, '5 minutes'], [900, '15 minutes'], [1800, '30 minutes'], [3600, '1 hour'], [14400, '4 hours']] as const;
type Consent = { id: number; action: 'granted' | 'changed' | 'withdrawn'; features: Partial<Record<Feature, boolean>>; noticeVersion: string; notice: string; at: string };

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-center justify-between gap-4 py-2.5"><dt className="text-muted">{label}</dt><dd className="text-right font-medium">{children}</dd></div>
);

export function DeviceDetail() {
  const { id } = useParams(), me = useMe(), qc = useQueryClient(), nav = useNavigate();
  const q = useQuery({ queryKey: ['devices', id], queryFn: () => get<Device>(`/devices/${id}`) });
  const consents = useQuery({ queryKey: ['consents', id], enabled: canManage(me), queryFn: () => get<{ records: Consent[] }>(`/devices/${id}/consents`) });
  const [msg, setMsg] = useState(''), [ask, setAsk] = useState<null | 'rename' | 'data' | 'device'>(null), [category, setCategory] = useState('all');
  const d = q.data;
  const patch = async (b: object) => {
    try { await api('PATCH', `/devices/${id}`, b); setMsg(d?.online ? 'Saved and sent to the phone.' : 'Saved. The phone picks this up when it next connects.'); } catch (e: any) { setMsg(e.message); }
    qc.invalidateQueries({ queryKey: ['devices'] });
  };
  const perm = (f: Feature) => {
    const p = d!.permissions[f];
    if (!d!.features[f]) return <span className="text-muted">Not shared</span>;
    if (!p || p === 'none') return <span className="text-bad">Agreed, but blocked on the phone</span>;
    return <span className="text-good">{p === 'partial' ? 'Selected items only' : p === 'approximate' ? 'Approximate only' : 'Working'}</span>;
  };
  return (
    <Page title={d?.name || 'Device'} actions={d && canManage(me) && <>
      <button className="btn" onClick={() => setAsk('rename')}>Rename</button>
      <button className="btn" disabled={!d.online || d.monitoring === 'inactive'} onClick={() => api('POST', `/devices/${id}/sync`).then(() => setMsg('Asked the phone to send its latest data. It can take a while if its screen is off.'), (e) => setMsg(e.message))}>
        <RefreshCw size={16} aria-hidden />Sync now</button></>}>
      <Link to="/devices" className="mb-4 inline-flex items-center gap-1.5 text-muted hover:text-ink"><ArrowLeft size={16} aria-hidden />All devices</Link>
      {msg && <p role="status" className="mb-4 rounded-lg bg-soft px-3.5 py-2.5">{msg}</p>}
      <Load q={q}>{d && <div className="grid items-start gap-5 lg:grid-cols-2">
        <section className="card px-5 py-3">
          <dl className="divide-y divide-line">
            <Row label="Status"><Online d={d} /></Row>
            <Row label="Monitoring"><Monitoring d={d} /></Row>
            <Row label="Battery"><Battery d={d} /></Row>
            <Row label="Model">{d.manufacturer} {d.model}</Row>
            <Row label="Android version">{d.androidVersion}</Row>
            <Row label="Last connection">{d.lastSeenAt ? dateTime(d.lastSeenAt) : 'Never'}</Row>
            <Row label="Registered">{dateTime(d.registeredAt)}</Row>
          </dl>
        </section>
        <section className="card px-5 py-4">
          <h2 className="text-lg font-semibold">What this phone shares</h2>
          <dl className="mt-1 divide-y divide-line">{FEATURES.map(([f, l]) => <Row key={f} label={l}>{perm(f)}</Row>)}</dl>
          <p className="mt-2 text-sm text-muted">Only the person using the phone can change this, in the app.</p>
        </section>
        {canManage(me) && <>
          <section className="card px-5 py-4">
            <h2 className="text-lg font-semibold">Collection settings</h2>
            <label className="mt-3 block font-medium">Record location every
              <select className="field mt-1.5" value={d.locationIntervalSec} onChange={(e) => patch({ locationIntervalSec: Number(e.target.value) })}>
                {INTERVALS.map(([s, l]) => <option key={s} value={s}>{l}</option>)}
              </select></label>
            <label className="mt-4 flex items-start gap-3"><input type="checkbox" className="mt-1 size-4 accent-brand" checked={d.syncOriginalMedia} onChange={(e) => patch({ syncOriginalMedia: e.target.checked })} />
              <span><span className="font-medium">Upload full-size photos and videos</span><span className="block text-muted">When off, only thumbnails are stored from now on.</span></span></label>
          </section>
          <section className="card px-5 py-4">
            <h2 className="text-lg font-semibold">Consent record</h2>
            <ul className="mt-2 divide-y divide-line">
              {consents.data?.records.map((c) => (
                <li key={c.id} className="py-2.5">
                  <details><summary><span className="font-medium">{{ granted: 'Agreed', changed: 'Changed', withdrawn: 'Withdrawn' }[c.action]}</span> <span className="text-muted">{dateTime(c.at)}</span></summary>
                    {c.action !== 'withdrawn' && <p className="mt-2">Shared: {FEATURES.filter(([f]) => c.features[f]).map(([, l]) => l).join(', ')}</p>}
                    <p className="mt-2 whitespace-pre-wrap rounded-lg bg-soft p-3 text-sm">{c.notice}</p></details>
                </li>
              ))}
              {consents.data?.records.length === 0 && <li className="py-2.5 text-muted">Nobody has agreed to monitoring on this phone yet.</li>}
            </ul>
          </section>
        </>}
        {me.role === 'owner' && (
          <section className="card px-5 py-4 lg:col-span-2">
            <h2 className="text-lg font-semibold">Delete data</h2>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label><span className="sr-only">Data to delete</span><select className="field" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="all">All collected data</option>{FEATURES.map(([f, l]) => <option key={f} value={f}>{l}</option>)}</select></label>
              <button className="btn btn-danger" onClick={() => setAsk('data')}>Delete this data</button>
              <button className="btn btn-danger md:ml-auto" onClick={() => setAsk('device')}>Remove device</button>
            </div>
          </section>
        )}
        {ask === 'rename' && <Dialog title="Rename device" onClose={() => setAsk(null)}>
          <form onSubmit={(e) => { e.preventDefault(); patch({ name: new FormData(e.currentTarget).get('name') }); setAsk(null); }}>
            <label className="block font-medium">Name<input name="name" defaultValue={d.name} required maxLength={100} className="field mt-1.5" /></label>
            <button className="btn btn-primary mt-5 w-full">Save name</button></form></Dialog>}
        {ask === 'data' && <Confirm title="Delete this data?" action="Delete data" onClose={() => setAsk(null)}
          body={`${category === 'all' ? 'Everything collected' : FEATURES.find(([f]) => f === category)![1]} from ${d.name} will be deleted, including stored files. This cannot be undone. The phone keeps sharing new data until it is stopped there.`}
          onYes={async () => { await api('DELETE', `/devices/${id}/data?category=${category}`); setMsg('Data deleted.'); }} />}
        {ask === 'device' && <Confirm title={`Remove ${d.name}?`} action="Remove device" onClose={() => setAsk(null)}
          body="The phone stops sharing and all of its collected data is deleted. The consent record is kept. This cannot be undone."
          onYes={async () => { await api('DELETE', `/devices/${id}`); qc.invalidateQueries({ queryKey: ['devices'], exact: true }); nav('/devices'); }} />}
      </div>}</Load>
    </Page>
  );
}
