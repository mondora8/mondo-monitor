import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { api, get } from '../api';
import { dateTime, DevicePicker, Dialog, duration, Empty, Load, Page, SharingNote, Tabs, useDevice } from '../ui';

type Item = { id: string; kind: 'photo' | 'video'; mime: string; name: string; size: number; width: number | null; height: number | null; durationMs: number | null; takenAt: string | null; uploadedAt: string; thumbUrl: string; hasOriginal: boolean };
type Kind = 'all' | 'photo' | 'video';
const mb = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`);

function Viewer({ item, onClose }: { item: Item; onClose: () => void }) {
  const q = useQuery({ queryKey: ['original', item.id], enabled: item.hasOriginal, staleTime: 5 * 60e3, gcTime: 0, queryFn: () => get<{ url: string }>(`/media/${item.id}/original`) });
  const [sure, setSure] = useState(false), [err, setErr] = useState(''), [broken, setBroken] = useState(false);
  return (
    <Dialog title={item.kind === 'photo' ? 'Photo' : 'Video'} onClose={onClose}>
      <div className="grid min-h-40 place-items-center overflow-hidden rounded-lg bg-soft">
        {q.data && item.kind === 'video' ? <video src={q.data.url} poster={item.thumbUrl} controls className="max-h-[60dvh] w-full" />
          : <img src={q.data && !broken ? q.data.url : item.thumbUrl} onError={() => setBroken(true)} alt={item.name} className="max-h-[60dvh] object-contain" />}
      </div>
      {!item.hasOriginal && <p className="mt-3 text-muted">Only the thumbnail was stored for this item.</p>}
      {broken && <p className="mt-3 text-muted">This browser cannot show {item.mime}. Open the original to download it.</p>}
      {(q.error || err) && <p role="alert" className="mt-3 text-bad">{err || q.error!.message}</p>}
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <dt className="text-muted">Name</dt><dd className="break-all">{item.name}</dd>
        <dt className="text-muted">Created</dt><dd>{item.takenAt ? dateTime(item.takenAt) : 'Not recorded'}</dd>
        <dt className="text-muted">Uploaded</dt><dd>{dateTime(item.uploadedAt)}</dd>
        <dt className="text-muted">Size</dt><dd>{mb(item.size)}{item.width ? `, ${item.width} × ${item.height}` : ''}</dd>
      </dl>
      <div className="mt-5 flex justify-between gap-2">
        <button className="btn btn-danger" onClick={async () => {
          if (!sure) return setSure(true);
          try { await api('DELETE', `/media/${item.id}`); onClose(); } catch (e: any) { setErr(e.message); }
        }}>{sure ? 'Confirm delete' : 'Delete'}</button>
        {q.data && <a className="btn" href={q.data.url} target="_blank" rel="noreferrer">Open original</a>}
      </div>
    </Dialog>
  );
}

export function Gallery() {
  const s = useDevice(), id = s.device?.id;
  const [kind, setKind] = useState<Kind>('all'), [offset, setOffset] = useState(0), [open, setOpen] = useState<Item | null>(null);
  const q = useQuery({
    // Links to storage last 10 minutes, so an open page renews them before that.
    queryKey: ['media', id, kind, offset], enabled: !!id, refetchInterval: 8 * 60e3, placeholderData: (p, prev) => (prev?.queryKey[1] === id ? keepPreviousData(p) : undefined),
    queryFn: () => get<{ total: number; items: Item[] }>(`/devices/${id}/media?offset=${offset}${kind === 'all' ? '' : `&kind=${kind}`}`),
  });
  return (
    <Page title="Gallery" actions={<DevicePicker s={{ ...s, select: (d) => { setOffset(0); s.select(d); } }} />}>
      <Load q={s.q}>{!s.device ? <Empty title="No devices yet"><p>Register a phone to see the media it shares.</p></Empty> : <>
        <div className="mb-5"><Tabs value={kind} onChange={(k) => { setKind(k); setOffset(0); }} items={[['all', 'All'], ['photo', 'Photos'], ['video', 'Videos']]} /></div>
        <SharingNote d={s.device} feature="gallery" what="photos and videos" />
        <Load q={q}>{q.data && (!q.data.total ? <Empty title="No shared media yet"><p>Photos and videos appear here once the phone has uploaded them.</p></Empty> : <>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {q.data.items.map((m) => (
              <li key={m.id}><button className="group block w-full text-left" onClick={() => setOpen(m)}>
                <span className="relative block aspect-square overflow-hidden rounded-xl bg-soft">
                  <img src={m.thumbUrl} alt={m.name} loading="lazy" className="size-full object-cover" />
                  {m.kind === 'video' && <span className="num absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-white"><Play size={12} fill="currentColor" aria-label="Video" />{m.durationMs != null && duration(m.durationMs)}</span>}
                </span>
                <span className="mt-1.5 block text-sm text-muted">Uploaded {dateTime(m.uploadedAt)}</span></button></li>
            ))}
          </ul>
          {q.data.total > 48 && <div className="mt-5 flex items-center gap-3">
            <button className="btn" disabled={!offset} onClick={() => setOffset(offset - 48)}>Newer</button>
            <button className="btn" disabled={offset + 48 >= q.data.total} onClick={() => setOffset(offset + 48)}>Older</button>
            <span className="num text-muted">{offset + 1} to {Math.min(offset + 48, q.data.total)} of {q.data.total}</span></div>}
        </>)}</Load>
      </>}</Load>
      {open && <Viewer item={open} onClose={() => setOpen(null)} />}
    </Page>
  );
}
