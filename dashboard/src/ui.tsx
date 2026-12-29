import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Ban, CheckCircle2, CircleSlash, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { get, type Admin, type Device } from './api';

export const Me = createContext<Admin>(null!);
export const useMe = () => useContext(Me);
export const canManage = (a: Admin) => a.role !== 'viewer';

export const Logo = ({ size = 32 }: { size?: number }) => <img src="/icon.svg" width={size} height={size} alt="" />;

export const dateTime = (s: string) => new Date(s).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const clock = (s: string) => new Date(s).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
export function ago(s: string | null) {
  if (!s) return 'never';
  const sec = Math.max(0, (Date.now() - Date.parse(s)) / 1000);
  if (sec < 45) return 'just now';
  const f = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });
  if (sec < 3570) return f.format(-Math.round(sec / 60), 'minute');
  if (sec < 86400) return f.format(-Math.round(sec / 3600), 'hour');
  if (sec < 86400 * 14) return f.format(-Math.round(sec / 86400), 'day');
  return new Date(s).toLocaleDateString(undefined, { dateStyle: 'medium' });
}
export function duration(ms: number) {
  const m = Math.round(ms / 60000);
  if (ms > 0 && m < 1) return `${Math.max(1, Math.round(ms / 1000))} s`;
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
/** Local calendar day as YYYY-MM-DD, `back` days ago. */
export function localDay(back = 0) {
  const d = new Date();
  d.setDate(d.getDate() - back);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function Page({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => { document.title = `${title} – Mondo Monitor`; }, [title]);
  return (
    <div className="mx-auto max-w-6xl px-4 py-5 md:px-8 md:py-8">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
      {children}
    </div>
  );
}
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="card px-6 py-12 text-center">
    <p className="font-semibold">{title}</p>
    {children && <div className="mx-auto mt-1.5 max-w-md text-muted">{children}</div>}
  </div>
);
export function Load({ q, children }: { q: { isPending: boolean; error: Error | null; data?: any; refetch: () => void }; children: ReactNode }) {
  if (q.data === undefined && q.error) return (
    <Empty title="This could not be loaded">
      <p>{q.error.message}</p><button className="btn mt-4" onClick={() => q.refetch()}>Try again</button>
    </Empty>
  );
  if (q.isPending) return <div className="card h-48 animate-pulse" role="status" aria-label="Loading" />;
  return <>{children}</>;
}

const STATE = {
  active: { Icon: CheckCircle2, text: 'Monitoring', cls: 'text-good' },
  limited: { Icon: AlertTriangle, text: 'Partly working', cls: 'text-warn' },
  blocked: { Icon: Ban, text: 'Blocked by permissions', cls: 'text-bad' },
  inactive: { Icon: CircleSlash, text: 'Not monitoring', cls: 'text-muted' },
};
export function Monitoring({ d }: { d: Device }) {
  const s = STATE[d.monitoring];
  return <span className={`inline-flex items-center gap-1.5 font-medium ${s.cls}`}><s.Icon size={16} aria-hidden />{s.text}</span>;
}
export const Online = ({ d }: { d: Device }) => (
  <span className="inline-flex items-center gap-2">
    <span className={`size-2.5 rounded-full ${d.online ? 'bg-good' : 'border-2 border-muted'}`} aria-hidden />
    {d.online ? 'Online' : 'Offline'}
  </span>
);

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}
      className="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-2xl border border-line bg-card p-0 text-ink backdrop:bg-black/50">
      <div className="flex items-center justify-between gap-4 border-b border-line py-3 pl-5 pr-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button className="grid size-10 place-items-center rounded-lg hover:bg-soft" aria-label="Close" onClick={() => ref.current?.close()}><X size={18} /></button>
      </div>
      <div className="p-5">{children}</div>
    </dialog>
  );
}
export function Confirm({ title, body, action, onYes, onClose }: { title: string; body: ReactNode; action: string; onYes: () => Promise<unknown>; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="text-muted">{body}</div>
      {err && <p role="alert" className="mt-3 text-bad">{err}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn border-transparent bg-bad text-card hover:bg-bad hover:opacity-90" disabled={busy}
          onClick={async () => { setBusy(true); try { await onYes(); onClose(); } catch (e: any) { setErr(e.message); setBusy(false); } }}>{action}</button>
      </div>
    </Dialog>
  );
}

export const useDevices = () => useQuery({ queryKey: ['devices'], queryFn: () => get<Device[]>('/devices') });

/** The chosen device lives in the URL, and is remembered between sections. */
export function useDevice() {
  const q = useDevices();
  const [params, setParams] = useSearchParams();
  const want = params.get('device') || sessionStorage.getItem('device');
  const device = q.data?.find((d) => d.id === want) || q.data?.[0];
  const select = (id: string) => {
    sessionStorage.setItem('device', id);
    setParams((p) => { p.set('device', id); return p; }, { replace: true });
  };
  return { q, device, select };
}
export function DevicePicker({ s }: { s: ReturnType<typeof useDevice> }) {
  if (!s.q.data?.length) return null;
  return (
    <label className="flex items-center gap-2"><span className="sr-only">Device</span>
      <select className="field max-w-60" value={s.device?.id} onChange={(e) => s.select(e.target.value)}>
        {s.q.data.map((d) => <option key={d.id} value={d.id}>{d.name}{d.online ? '' : ' (offline)'}</option>)}
      </select>
    </label>
  );
}
/** Explains an empty section truthfully: not shared, not permitted, or simply nothing yet. */
export function SharingNote({ d, feature, what }: { d: Device; feature: 'activity' | 'text' | 'gallery' | 'location'; what: string }) {
  const p = d.permissions[feature];
  let msg = '';
  if (d.monitoring === 'inactive') msg = `Monitoring is off on this phone, so no new ${what} will arrive.`;
  else if (!d.features[feature]) msg = `The person using this phone has not agreed to share ${what}.`;
  else if (!p || p === 'none') msg = feature === 'text' ? 'The Mondo keyboard is not the selected keyboard on this phone, so no typed text can arrive.'
    : `Android permission is missing${feature === "location" ? ", or location is switched off," : ""} on the phone, so no new ${what} can arrive.`;
  else if (p === 'partial') msg = 'Only the photos and videos chosen on the phone are shared.';
  else if (p === 'approximate') msg = 'The phone shares approximate location only, so positions may be a few kilometres off.';
  if (!msg) return null;
  return <p className="mb-4 flex items-start gap-2 rounded-lg bg-soft px-3.5 py-2.5"><AlertTriangle size={17} className="mt-0.5 shrink-0 text-warn" aria-hidden />{msg}</p>;
}
export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: [T, string][] }) {
  return (
    <div role="group" className="inline-flex max-w-full overflow-x-auto rounded-lg border border-line bg-card p-1">
      {items.map(([v, l]) => (
        <button key={v} aria-pressed={v === value} onClick={() => onChange(v)}
          className={`min-h-8 whitespace-nowrap rounded-md px-3 font-medium ${v === value ? 'bg-brand text-brand-ink' : 'text-muted hover:text-ink'}`}>{l}</button>
      ))}
    </div>
  );
}
