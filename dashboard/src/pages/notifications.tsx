import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { HardDrive, Images, MapPin, Play, ShieldAlert, Square, Wifi, WifiOff } from 'lucide-react';
import { api, get, type Notice } from '../api';
import { ago, canManage, dateTime, Empty, Load, Page, useMe } from '../ui';

const NAMES: Record<string, string> = { activity: 'app activity', text: 'typed text', gallery: 'gallery', location: 'location' };
export function describe(n: Notice) {
  switch (n.type) {
    case 'device_offline': return 'went offline';
    case 'device_online': return 'reconnected';
    case 'media_uploaded': return n.count === 1 ? 'uploaded a photo or video' : `uploaded ${n.count} photos or videos`;
    case 'location_update': return n.count === 1 ? 'sent a location update' : `sent ${n.count} location updates`;
    case 'permissions_revoked': return `revoked permission: ${n.detail.split(',').map((f) => NAMES[f] || f).join(', ')}`;
    case 'monitoring_started': return 'started monitoring';
    case 'monitoring_stopped': return 'stopped monitoring';
    case 'storage_full': return 'could not upload: the server’s media storage limit is reached';
    default: return n.type;
  }
}
const ICON: Record<string, typeof Wifi> = { device_offline: WifiOff, device_online: Wifi, media_uploaded: Images, location_update: MapPin, permissions_revoked: ShieldAlert, monitoring_started: Play, monitoring_stopped: Square, storage_full: HardDrive };

export function Notifications() {
  const qc = useQueryClient(), me = useMe();
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => get<Notice[]>('/notifications') });
  const unread = q.data?.filter((n) => !n.read) || [];
  const read = async (ids: number[]) => { await api('POST', '/notifications/read', { ids }); qc.invalidateQueries({ queryKey: ['notifications'] }); };
  const link = (n: Notice) => (n.type === 'media_uploaded' && canManage(me) ? `/gallery?device=${n.deviceId}` : n.type === 'location_update' && canManage(me) ? `/location?device=${n.deviceId}` : `/devices/${n.deviceId}`);
  return (
    <Page title="Notifications" actions={unread.length > 0 && <button className="btn" onClick={() => read(unread.map((n) => n.id))}>Mark all as read</button>}>
      <Load q={q}>{!q.data?.length ? <Empty title="No notifications yet"><p>You will hear about phones going offline, new media, location updates and revoked permissions.</p></Empty> : (
        <ul className="card divide-y divide-line">
          {q.data.map((n) => {
            const Icon = ICON[n.type] || Wifi, bad = n.type === 'permissions_revoked' || n.type === 'device_offline' || n.type === 'storage_full';
            return <li key={n.id}><Link to={link(n)} onClick={() => { if (!n.read) read([n.id]); }} className="flex items-center gap-4 px-5 py-3 hover:bg-soft">
              <Icon size={19} aria-hidden className={`shrink-0 ${bad ? 'text-warn' : 'text-muted'}`} />
              <span className={`min-w-0 flex-1 ${n.read ? '' : 'font-semibold'}`}>{n.deviceName} {describe(n)}{!n.read && <span className="sr-only"> (unread)</span>}</span>
              <time dateTime={n.at} title={dateTime(n.at)} className="shrink-0 text-sm text-muted">{ago(n.at)}</time>
              <span className={`size-2 shrink-0 rounded-full ${n.read ? '' : 'bg-brand'}`} aria-hidden /></Link></li>;
          })}
        </ul>)}</Load>
    </Page>
  );
}
