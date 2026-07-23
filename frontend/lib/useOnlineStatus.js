'use client';
import { useEffect, useState } from 'react';

// Detects loss of internet connection (not just server reachability) via
// the browser's online/offline events, per the assessment's requirement
// that the app "must detect the absence of an internet connection and
// notify the user."
export function useOnlineStatus() {
  const [online, setOnline] = useState(true);

  useEffect(() => {
    setOnline(navigator.onLine);
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  return online;
}
