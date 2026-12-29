import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { get } from '../api';
import { ago, canManage, clock, dateTime, DevicePicker, duration, Empty, Load, localDay, Page, SharingNote, Tabs, useDevice, useMe } from '../ui';

type Usage = { days: { day: string; screenMs: number; screenOns: number }[]; apps: { package: string; label: string; opens: number; ms: number; lastUsedAt: string }[]; updatedAt: string | null };
type View = 'usage' | 'timeline' | 'apps' | 'text';

const dayName = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, o);

/** One series, so no legend: the heading names it. The highest day is labelled; the rest on hover or focus. */
function ScreenTime({ usage, span }: { usage: Usage; span: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const by = new Map(usage.days.map((d) => [d.day, d]));
  const days = Array.from({ length: span }, (_, i) => localDay(span - 1 - i)).map((day) => by.get(day) || { day, screenMs: 0, screenOns: 0 });
  const H = 3600e3, top = Math.max(H, ...days.map((d) => d.screenMs));
  const step = [1, 2, 3, 4, 6, 8, 12].find((s) => top / (s * H) <= 4) || 12;
  const max = Math.ceil(top / (step * H)) * step * H;
  const ticks = Array.from({ length: max / (step * H) + 1 }, (_, i) => i * step);
  const peak = days.reduce((m, d, i) => (d.screenMs > days[m].screenMs ? i : m), 0);
  return (
    <figure className="relative">
      <div className="relative ml-9 mt-6 h-52">
        {ticks.map((t) => <div key={t} className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(t * H / max) * 100}%` }}>
          <span className="num absolute -left-9 -top-2.5 w-7 text-right text-xs text-muted">{t} h</span></div>)}
        <div className="absolute inset-0 flex">
          {days.map((d, i) => (
            <button key={d.day} type="button" aria-label={`${dayName(d.day, { dateStyle: 'medium' })}: ${duration(d.screenMs)}, screen on ${d.screenOns} times`}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
              className="relative flex h-full flex-1 items-end justify-center px-px">
              <span className={`relative block w-full max-w-6 rounded-t bg-brand ${hover !== null && hover !== i ? 'opacity-50' : ''}`} style={{ height: `${(d.screenMs / max) * 100}%` }}>
                {i === peak && d.screenMs > 0 && hover === null && <span className="num absolute -top-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-xs font-medium">{duration(d.screenMs)}</span>}
              </span>
            </button>
          ))}
        </div>
        {hover !== null && (
          <div className="card pointer-events-none absolute z-10 -translate-y-full whitespace-nowrap px-3 py-2 text-sm shadow-lg"
            style={{ bottom: 'auto', top: 0, ...(hover < span / 2 ? { left: `${(hover / span) * 100}%` } : { right: `${((span - 1 - hover) / span) * 100}%` }) }}>
            <b className="num block">{duration(days[hover].screenMs)}</b>
            <span className="text-muted">{dayName(days[hover].day, { weekday: 'short', day: 'numeric', month: 'short' })}, screen on {days[hover].screenOns} times</span>
          </div>
        )}
      </div>
      <div className="ml-9 mt-1.5 flex text-xs text-muted" aria-hidden>
        {days.map((d, i) => <span key={d.day} className="flex-1 whitespace-nowrap text-center">
          {span <= 7 ? dayName(d.day, { weekday: 'short' }) : (span - 1 - i) % 7 === 0 ? <span className="inline-block w-0 [direction:rtl]">{dayName(d.day, { day: 'numeric', month: 'short' })}</span> : ''}</span>)}
      </div>
    </figure>
  );
}

const SPANS: ['1' | '7' | '30', string][] = [['1', 'Today'], ['7', '7 days'], ['30', '30 days']];

function UsageView({ id }: { id: string }) {
  const [span, setSpan] = useState<'1' | '7' | '30'>('7');
  const q = useQuery({ queryKey: ['usage', id, span, localDay()], queryFn: () => get<Usage>(`/devices/${id}/usage?from=${localDay(Number(span) - 1)}&to=${localDay()}`) });
  const total = q.data?.days.reduce((s, d) => s + d.screenMs, 0) || 0, ons = q.data?.days.reduce((s, d) => s + d.screenOns, 0) || 0;
  const longest = q.data?.apps[0]?.ms || 1;
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><Tabs value={span} onChange={setSpan} items={SPANS} />
      {q.data?.updatedAt && <span className="text-muted">Data up to {ago(q.data.updatedAt)}</span>}</div>
    <Load q={q}>{q.data && (!q.data.days.length && !q.data.apps.length ? <Empty title="No usage in this period"><p>App usage appears here after the phone syncs.</p></Empty> : (
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <section className="card p-5">
          <h2 className="font-semibold">Screen time</h2>
          <p className="mt-1 text-3xl font-semibold tracking-tight">{duration(total / (span === '1' ? 1 : Math.max(1, q.data.days.length)))}</p>
          <p className="text-muted">{span === '1' ? `today, screen on ${ons} times` : `average over the ${q.data.days.length} days with data`}</p>
          {span !== '1' && <ScreenTime usage={q.data} span={Number(span)} />}
        </section>
        <section className="card p-5">
          <h2 className="font-semibold">Apps by time in use</h2>
          <ul className="mt-3 grid gap-3">
            {q.data.apps.slice(0, 25).map((a) => (
              <li key={a.package} title={a.package}>
                <div className="flex justify-between gap-3"><span className="truncate">{a.label}</span><span className="num shrink-0 font-medium">{duration(a.ms)}</span></div>
                <div className="mt-1 h-2 rounded-r bg-brand" style={{ width: `${Math.max(0.5, (a.ms / longest) * 100)}%` }} aria-hidden />
                <p className="mt-0.5 text-sm text-muted">Opened {a.opens} {a.opens === 1 ? 'time' : 'times'}, last {ago(a.lastUsedAt)}</p>
              </li>
            ))}
            {!q.data.apps.length && <li className="text-muted">No apps were used.</li>}
          </ul>
        </section>
      </div>
    ))}</Load>
  </>;
}

const EVENT: Record<string, string> = {
  app_opened: 'Opened Mondo Monitor', app_closed: 'Left Mondo Monitor', screen_viewed: 'Viewed a screen in Mondo Monitor', check_in_sent: 'Sent a check-in',
  monitoring_paused: 'Stopped monitoring', monitoring_started: 'Started monitoring', boot: 'Phone restarted', sharing_changed: 'Changed what is shared',
};
function Timeline({ id }: { id: string }) {
  const [day, setDay] = useState(localDay());
  const q = useQuery({
    queryKey: ['timeline', id, day], enabled: !!day,
    queryFn: () => get<{ sessions: { label: string; startedAt: string; endedAt: string }[]; events: { type: string; at: string; detail: string | null }[] }>(`/devices/${id}/timeline?day=${day}`),
  });
  const rows = q.data && [
    ...q.data.sessions.map((s) => ({ at: s.startedAt, text: s.label, sub: duration(Date.parse(s.endedAt) - Date.parse(s.startedAt)), own: false })),
    ...q.data.events.map((e) => ({ at: e.at, text: EVENT[e.type] || e.type, sub: e.detail || '', own: true })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return <>
    <label className="mb-4 flex items-center gap-2 font-medium">Day<input type="date" className="field max-w-48" value={day} max={localDay()} onChange={(e) => setDay(e.target.value)} /></label>
    <Load q={q}>{rows && (!rows.length ? <Empty title="Nothing recorded on this day" /> : (
      <ol className="card divide-y divide-line">
        {rows.map((r, i) => <li key={i} className="flex items-baseline gap-4 px-5 py-2.5"><time dateTime={r.at} className="num w-20 shrink-0 text-muted">{clock(r.at)}</time>
          <span className={`min-w-0 flex-1 truncate ${r.own ? 'text-muted' : 'font-medium'}`}>{r.text}</span><span className="num shrink-0 text-muted">{r.sub}</span></li>)}
      </ol>))}</Load>
  </>;
}

function Apps({ id }: { id: string }) {
  const [find, setFind] = useState('');
  const q = useQuery({ queryKey: ['apps', id], queryFn: () => get<{ package: string; label: string; version: string; installedAt: string | null }[]>(`/devices/${id}/apps`) });
  const rows = q.data?.filter((a) => `${a.label} ${a.package}`.toLowerCase().includes(find.toLowerCase()));
  return <Load q={q}>{!q.data?.length ? <Empty title="No app list yet"><p>The phone sends its list of installed apps when it syncs.</p></Empty> : <>
    <label><span className="sr-only">Search apps</span><input type="search" className="field mb-4 max-w-sm" placeholder={`Search ${q.data.length} apps`} value={find} onChange={(e) => setFind(e.target.value)} /></label>
    <ul className="card divide-y divide-line">
      {rows!.map((a) => <li key={a.package} className="flex items-center justify-between gap-4 px-5 py-2.5">
        <span className="min-w-0"><span className="block truncate font-medium">{a.label}</span><span className="block truncate text-sm text-muted">{a.package}</span></span>
        <span className="shrink-0 text-right text-sm text-muted">{a.version && `Version ${a.version}`}{a.installedAt && <span className="block">Installed {new Date(a.installedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</span>}</span></li>)}
      {!rows!.length && <li className="px-5 py-6 text-muted">No app matches “{find}”.</li>}
    </ul></>}</Load>;
}

function TypedText({ id }: { id: string }) {
  type Entry = { id: number; at: string; field: string; text: string };
  const q = useInfiniteQuery({
    queryKey: ['text', id], initialPageParam: 0,
    queryFn: ({ pageParam }) => get<Entry[]>(`/devices/${id}/text?limit=50${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (last) => (last.length === 50 ? last[49].id : undefined),
  });
  const rows = q.data?.pages.flat();
  return <Load q={q}>
    <p className="mb-4 text-muted">Text typed with the Mondo keyboard inside the Mondo Monitor app. Typing in other apps is never recorded, and passwords and card numbers are left out.</p>
    {!rows?.length ? <Empty title="No typed text yet" /> : <ul className="card divide-y divide-line">
      {rows.map((r) => <li key={r.id} className="px-5 py-3"><p className="whitespace-pre-wrap break-words">{r.text}</p><p className="mt-1 text-sm text-muted">{dateTime(r.at)}{r.field && `, ${r.field}`}</p></li>)}</ul>}
    {q.hasNextPage && <button className="btn mt-4" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Show older text</button>}
  </Load>;
}

export function Activity() {
  const s = useDevice(), me = useMe();
  const [view, setView] = useState<View>('usage');
  const items: [View, string][] = [['usage', 'Usage'], ['timeline', 'Timeline'], ['apps', 'Installed apps']];
  if (canManage(me)) items.push(['text', 'Typed text']);
  return (
    <Page title="Activity" actions={<DevicePicker s={s} />}>
      <Load q={s.q}>{!s.device ? <Empty title="No devices yet"><p>Register a phone to see its activity.</p></Empty> : <>
        <div className="mb-5"><Tabs value={view} onChange={setView} items={items} /></div>
        <SharingNote d={s.device} feature={view === 'text' ? 'text' : 'activity'} what={view === 'text' ? 'typed text' : 'app activity'} />
        <div key={s.device.id}>
          {view === 'usage' && <UsageView id={s.device.id} />}{view === 'timeline' && <Timeline id={s.device.id} />}
          {view === 'apps' && <Apps id={s.device.id} />}{view === 'text' && <TypedText id={s.device.id} />}
        </div></>}</Load>
    </Page>
  );
}
