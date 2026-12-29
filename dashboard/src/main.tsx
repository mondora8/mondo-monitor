import { StrictMode, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { Bell, ChartNoAxesColumn, Images, LogOut, MapPin, ScrollText, Smartphone, Users, WifiOff } from 'lucide-react';
import '@fontsource-variable/schibsted-grotesk';
import './index.css';
import { ApiError, connect, get, login, logout, refresh, setSignedOutHandler, setup, type Admin, type Notice } from './api';
import { Logo, Me } from './ui';
import { DeviceDetail, DeviceList } from './pages/devices';
import { Activity } from './pages/activity';
import { Gallery } from './pages/gallery';
import { LocationPage } from './pages/location';
import { describe, Notifications } from './pages/notifications';
import { Account, Audit, Team } from './pages/admin';

const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500) } },
});

function Login({ onDone }: { onDone: (a: Admin) => void }) {
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setErr('');
    try { onDone(await login(String(f.get('email')), String(f.get('password')))); } catch (x: any) { setErr(x.message); setBusy(false); }
  };
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <form onSubmit={submit} className="card w-full max-w-sm p-7">
        <Logo size={48} />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">Mondo Monitor</h1>
        <p className="mt-1 text-muted">Sign in to the admin dashboard.</p>
        <label className="mt-6 block font-medium">Email<input name="email" type="email" required autoComplete="username" className="field mt-1.5" /></label>
        <label className="mt-4 block font-medium">Password<input name="password" type="password" required autoComplete="current-password" className="field mt-1.5" /></label>
        {err && <p role="alert" className="mt-4 text-bad">{err}</p>}
        <button className="btn btn-primary mt-6 w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}

/** First run only. The secret sits after the #, which browsers never send to a server or its logs. */
function Setup({ onDone }: { onDone: (a: Admin) => void }) {
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), v = (k: string) => String(f.get(k));
    if (v('password') !== v('again')) { setErr('The two passwords are different.'); return; }
    setBusy(true); setErr('');
    try {
      const a = await setup({ token: location.hash.slice(1), name: v('name'), email: v('email'), password: v('password') });
      history.replaceState(null, '', '/');
      onDone(a);
    } catch (x: any) { setErr(x.message.replace(/^password: /, 'Password: ')); setBusy(false); }
  };
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <form onSubmit={submit} className="card w-full max-w-sm p-7">
        <Logo size={48} />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">Create the owner account</h1>
        <p className="mt-1 text-muted">The owner sees everything and can add other people. This page works once.</p>
        <label className="mt-6 block font-medium">Your name<input name="name" required maxLength={100} autoComplete="name" className="field mt-1.5" /></label>
        <label className="mt-4 block font-medium">Email<input name="email" type="email" required autoComplete="username" className="field mt-1.5" /></label>
        <label className="mt-4 block font-medium">Password<input name="password" type="password" required minLength={12} autoComplete="new-password" aria-describedby="pw-hint" className="field mt-1.5" /></label>
        <p id="pw-hint" className="mt-1 text-sm text-muted">At least 12 characters.</p>
        <label className="mt-4 block font-medium">Password again<input name="again" type="password" required autoComplete="new-password" className="field mt-1.5" /></label>
        {err && <p role="alert" className="mt-4 text-bad">{err}</p>}
        <button className="btn btn-primary mt-6 w-full" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
      </form>
    </main>
  );
}

const TOPIC_KEYS: Record<string, string[][]> = {
  devices: [['devices'], ['consents']], activity: [['usage'], ['timeline'], ['apps']], text: [['text']],
  gallery: [['media']], location: [['locations']], notifications: [['notifications']],
};

function Shell({ me, onSignOut }: { me: Admin; onSignOut: () => void }) {
  const [live, setLive] = useState<boolean | null>(null);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const notices = useQuery({ queryKey: ['notifications'], queryFn: () => get<Notice[]>('/notifications') });
  const unread = notices.data?.filter((n) => !n.read).length || 0;
  const was = useRef(false);

  useEffect(() => connect(
    async (p) => {
      if (p.topic === 'data_deleted') { client.invalidateQueries(); return; }
      for (const queryKey of TOPIC_KEYS[p.topic] || []) client.invalidateQueries({ queryKey });
      if (p.topic === 'notifications' && !p.quiet) {
        const list = await client.fetchQuery({ queryKey: ['notifications'], queryFn: () => get<Notice[]>('/notifications'), staleTime: 0 }).catch(() => []);
        const n = list.find((x) => x.deviceId === p.deviceId && x.type === p.notificationType);
        if (!n) return;
        const id = Date.now() + Math.random();
        setToasts((t) => [...t.slice(-2), { id, text: `${n.deviceName}: ${describe(n)}` }]);
        setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 7000);
      }
    },
    (up) => {
      // Whatever was missed while disconnected is fetched on return.
      if (up && was.current) client.invalidateQueries();
      was.current = true;
      setLive(up);
    },
  ), []);

  const nav = [
    ['/devices', 'Devices', Smartphone], ['/activity', 'Activity', ChartNoAxesColumn],
    ...(me.role === 'viewer' ? [] : [['/gallery', 'Gallery', Images], ['/location', 'Location', MapPin]] as const),
    ['/notifications', 'Notifications', Bell],
  ] as const;
  const more = me.role === 'owner' ? [['/team', 'Team', Users], ['/audit', 'Audit log', ScrollText]] as const : [];
  const item = 'relative flex items-center gap-3 rounded-lg px-3 min-h-11 font-medium text-muted hover:bg-soft hover:text-ink aria-[current=page]:bg-soft aria-[current=page]:text-ink';
  const badge = (to: string) => to === '/notifications' && unread > 0 &&
    <span className="num ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1.5 text-xs font-semibold text-brand-ink max-md:absolute max-md:left-1/2 max-md:top-0.5">{unread > 99 ? '99+' : unread}</span>;

  return (
    <Me value={me}>
      <div className="md:flex">
        <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line bg-card p-3 md:flex">
          <div className="flex items-center gap-2.5 px-2 pb-5 pt-2 text-lg font-semibold tracking-tight"><Logo />Mondo Monitor</div>
          <nav className="grid gap-1">
            {[...nav, ...more].map(([to, label, Icon]) => <NavLink key={to} to={to} className={item}><Icon size={19} aria-hidden />{label}{badge(to)}</NavLink>)}
          </nav>
          <div className="mt-auto border-t border-line pt-3">
            <NavLink to="/account" className={`${item} flex-col items-start! gap-0! py-2`}><span className="text-ink">{me.name}</span><span className="text-sm capitalize">{me.role}</span></NavLink>
            <button className={`${item} w-full`} onClick={onSignOut}><LogOut size={19} aria-hidden />Sign out</button>
          </div>
        </aside>
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2.5 border-b border-line bg-card px-4 font-semibold md:hidden">
          <Logo size={28} />Mondo Monitor
          <details className="relative ml-auto">
            <summary className="grid h-10 list-none place-items-center rounded-lg px-3 font-medium text-muted">Menu</summary>
            <div className="card absolute right-0 top-11 grid w-52 gap-1 p-2 shadow-lg" onClick={(e) => e.currentTarget.parentElement!.removeAttribute('open')}>
              {more.map(([to, label, Icon]) => <NavLink key={to} to={to} className={item}><Icon size={19} aria-hidden />{label}</NavLink>)}
              <NavLink to="/account" className={item}>Your account</NavLink>
              <button className={item} onClick={onSignOut}><LogOut size={19} aria-hidden />Sign out</button>
            </div>
          </details>
        </header>
        <main className="min-w-0 flex-1 max-md:pb-20">
          {live === false && <p role="status" className="flex items-center gap-2 bg-soft px-4 py-2 md:px-8"><WifiOff size={16} aria-hidden />Live updates are interrupted. Reconnecting…</p>}
          <Routes>
            <Route path="/devices" element={<DeviceList />} />
            <Route path="/devices/:id" element={<DeviceDetail />} />
            <Route path="/activity" element={<Activity />} />
            {me.role !== 'viewer' && <><Route path="/gallery" element={<Gallery />} /><Route path="/location" element={<LocationPage />} /></>}
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/account" element={<Account />} />
            {me.role === 'owner' && <><Route path="/team" element={<Team />} /><Route path="/audit" element={<Audit />} /></>}
            <Route path="*" element={<Navigate to="/devices" replace />} />
          </Routes>
        </main>
        <nav className="fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-card pb-[env(safe-area-inset-bottom)] md:hidden">
          {nav.map(([to, label, Icon]) => (
            <NavLink key={to} to={to} className="relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium text-muted aria-[current=page]:text-brand"><Icon size={21} aria-hidden />{to === '/notifications' ? 'Alerts' : label}{badge(to)}</NavLink>
          ))}
        </nav>
      </div>
      <div aria-live="polite" className="fixed bottom-20 right-4 z-30 grid gap-2 md:bottom-6">
        {toasts.map((t) => <div key={t.id} className="max-w-xs rounded-lg bg-ink px-4 py-3 text-page shadow-lg">{t.text}</div>)}
      </div>
    </Me>
  );
}

function App() {
  const [me, setMe] = useState<Admin | null | undefined>(undefined);
  const [err, setErr] = useState('');
  const start = useCallback(() => { setErr(''); refresh().then(setMe, (e) => setErr(e.message)); }, []);
  useEffect(() => { setSignedOutHandler(() => { client.clear(); setMe(null); }); start(); }, [start]);
  if (err) return <main className="grid min-h-dvh place-items-center p-6 text-center"><div><p>{err}</p><button className="btn mt-4" onClick={start}>Try again</button></div></main>;
  if (me === undefined) return null;
  if (!me && location.pathname === '/setup') return <Setup onDone={setMe} />;
  if (!me) return <Login onDone={setMe} />;
  return <Shell me={me} onSignOut={async () => { await logout(); client.clear(); sessionStorage.clear(); setMe(null); }} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={client}><BrowserRouter><App /></BrowserRouter></QueryClientProvider></StrictMode>,
);
