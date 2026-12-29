import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { get, type Point } from '../api';
import { ago, clock, dateTime, DevicePicker, Empty, Load, localDay, Page, SharingNote, useDevice } from '../ui';

let loading: Promise<void> | null = null;
function loadMaps(key: string) {
  loading ??= new Promise<void>((resolve, reject) => {
    (window as any).__mondoMaps = () => resolve();
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=quarterly&loading=async&callback=__mondoMaps`;
    s.onerror = () => { loading = null; reject(new Error('Google Maps could not be reached.')); };
    document.head.append(s);
  });
  return loading;
}

function MapView({ apiKey, last, history, focus }: { apiKey: string; last: Point; history: Point[]; focus: Point | null }) {
  const el = useRef<HTMLDivElement>(null), map = useRef<google.maps.Map>(null), info = useRef<google.maps.InfoWindow>(null);
  const [ready, setReady] = useState(false), [err, setErr] = useState('');
  useEffect(() => {
    // Google reports a rejected key only through this global.
    (window as any).gm_authFailure = () => setErr('Google rejected the Maps API key. Check that the key is valid, billing is on, and this site is an allowed referrer.');
    loadMaps(apiKey).then(() => {
      if (!el.current) return;
      map.current = new google.maps.Map(el.current, { center: last, zoom: 15, streetViewControl: false, mapTypeControl: false, clickableIcons: false });
      info.current = new google.maps.InfoWindow();
      setReady(true);
    }, (e) => setErr(e.message));
  }, [apiKey]);
  useEffect(() => {
    if (!ready || !map.current) return;
    const m = map.current, made: { setMap(m: google.maps.Map | null): void }[] = [];
    const show = (p: Point) => { info.current!.setContent(Object.assign(document.createElement('div'), { textContent: dateTime(p.at), style: 'color:#10262b' })); info.current!.setPosition(p); info.current!.open(m); };
    made.push(new google.maps.Polyline({ map: m, path: history, strokeColor: '#0B6E69', strokeWeight: 3, strokeOpacity: 0.8 }));
    for (const p of history.slice(0, 500)) {
      const c = new google.maps.Marker({ map: m, position: p, title: dateTime(p.at), icon: { path: google.maps.SymbolPath.CIRCLE, scale: 5, fillColor: '#0B6E69', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 } });
      c.addListener('click', () => show(p)); made.push(c);
    }
    if (last.accuracy) made.push(new google.maps.Circle({ map: m, center: last, radius: last.accuracy, fillColor: '#0B6E69', fillOpacity: 0.12, strokeWeight: 0, clickable: false }));
    const pin = new google.maps.Marker({ map: m, position: last, title: 'Last known location', zIndex: 9999 });
    pin.addListener('click', () => show(last)); made.push(pin);
    return () => made.forEach((x) => x.setMap(null));
  }, [ready, last, history]);
  useEffect(() => { if (ready) map.current!.panTo(focus || last); }, [ready, focus, last.id]);
  return <>{err && <p role="alert" className="p-4 text-bad">{err}</p>}<div ref={el} className={`h-[55dvh] w-full lg:h-[36rem] ${err ? 'hidden' : ''}`} /></>;
}

const coords = (p: Point) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;
const mapsLink = (p: Point) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;

export function LocationPage() {
  const s = useDevice(), id = s.device?.id;
  const [day, setDay] = useState(localDay()), [focus, setFocus] = useState<Point | null>(null);
  const settings = useQuery({ queryKey: ['settings'], staleTime: Infinity, queryFn: () => get<{ mapsKey: string }>('/settings') });
  const q = useQuery({
    queryKey: ['locations', id, day], enabled: !!id && !!day,
    queryFn: () => {
      const from = new Date(`${day}T00:00:00`), to = new Date(from); to.setDate(to.getDate() + 1);
      return get<{ last: Point | null; history: Point[] }>(`/devices/${id}/locations?from=${from.toISOString()}&to=${to.toISOString()}`);
    },
  });
  const last = q.data?.last, d = s.device;
  const sharing = d?.online && d.features.location && d.permissions.location && d.permissions.location !== 'none';
  return (
    <Page title="Location" actions={<DevicePicker s={{ ...s, select: (x) => { setFocus(null); s.select(x); } }} />}>
      <Load q={s.q}>{!d ? <Empty title="No devices yet"><p>Register a phone to see its location.</p></Empty> : <>
        <SharingNote d={d} feature="location" what="location" />
        <Load q={q}>{!last ? <Empty title="No location recorded yet"><p>The first position appears here as soon as the phone reports it.</p></Empty> : (
          <div className="grid items-start gap-5 lg:grid-cols-[1fr_20rem]">
            <div className="card overflow-hidden">
              {settings.data?.mapsKey ? <MapView key={d.id} apiKey={settings.data.mapsKey} last={last} history={q.data!.history} focus={focus} />
                : settings.data && <div className="px-6 py-16 text-center"><p className="font-semibold">The map needs a Google Maps API key</p>
                  <p className="mx-auto mt-1.5 max-w-md text-muted">Set GOOGLE_MAPS_API_KEY on the server and restart it. Positions below are live either way.</p></div>}
            </div>
            <div className="grid gap-5">
              <section className="card p-5">
                <h2 className="font-semibold">{sharing ? 'Current location' : 'Last known location'}</h2>
                <p className="num mt-2 select-all text-lg font-semibold">{coords(last)}</p>
                <p className="mt-1 text-muted">{dateTime(last.at)} ({ago(last.at)})</p>
                {last.accuracy != null && <p className="text-muted">Accurate to about {Math.round(last.accuracy)} m</p>}
                {!d.online && <p className="mt-2">The phone is offline. It last connected {ago(d.lastSeenAt)}.</p>}
                <a className="btn mt-4 w-full" href={mapsLink(last)} target="_blank" rel="noreferrer">Open in Google Maps<ExternalLink size={16} aria-hidden /></a>
              </section>
              <section className="card overflow-hidden">
                <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3"><h2 className="font-semibold">History</h2>
                  <label><span className="sr-only">Day</span><input type="date" className="field max-w-40" value={day} max={localDay()} onChange={(e) => setDay(e.target.value)} /></label></div>
                <ul className="max-h-80 divide-y divide-line overflow-y-auto">
                  {q.data!.history.map((p) => <li key={p.id}><button className="flex w-full justify-between gap-3 px-5 py-2 text-left hover:bg-soft" onClick={() => setFocus({ ...p })}>
                    <span className="num text-muted">{clock(p.at)}</span><span className="num">{coords(p)}</span></button></li>)}
                  {!q.data!.history.length && <li className="px-5 py-4 text-muted">Nothing recorded on this day.</li>}
                </ul>
              </section>
            </div>
          </div>)}</Load>
      </>}</Load>
    </Page>
  );
}
