'use client';
import { useOnlineStatus } from '../lib/useOnlineStatus';

export function OfflineBanner() {
  const online = useOnlineStatus();
  if (online) return null;
  return (
    <div className="offline-banner" role="alert">
      <span className="offline-dot" />
      No internet connection — showing cached comments. Reconnecting will resume automatically.
    </div>
  );
}
