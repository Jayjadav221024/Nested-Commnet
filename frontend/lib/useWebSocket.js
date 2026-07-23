'use client';
import { useEffect, useRef } from 'react';
import { getToken } from './api';

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || 'ws://localhost:4000/ws';
const MAX_BACKOFF_MS = 15000;

/**
 * Connects to the comment WebSocket, and:
 *  - on every (re)connect, sends { type: 'resume', lastEventId } so the
 *    server can replay exactly what this client missed — no polling
 *    fallback anywhere in this hook.
 *  - auto-reconnects with exponential backoff + jitter on close/error.
 *  - if the server reports `resync_required` (client was offline longer
 *    than the server's replay buffer), calls onResyncRequired() so the UI
 *    can re-fetch the first page via REST instead of silently going stale.
 */
export function useWebSocket({ onEvent, onResyncRequired, onStatusChange }) {
  const lastEventIdRef = useRef(0);
  const socketRef = useRef(null);
  const attemptRef = useRef(0);
  const closedByUsRef = useRef(false);

  useEffect(() => {
    closedByUsRef.current = false;

    function connect() {
      const token = getToken();
      const url = token ? `${WS_URL}?token=${encodeURIComponent(token)}` : WS_URL;
      const socket = new WebSocket(url);
      socketRef.current = socket;

      socket.onopen = () => {
        attemptRef.current = 0;
        onStatusChange?.('connected');
        socket.send(JSON.stringify({ type: 'resume', lastEventId: lastEventIdRef.current }));
      };

      socket.onmessage = (msg) => {
        let event;
        try {
          event = JSON.parse(msg.data);
        } catch (_e) {
          return;
        }
        if (event.type === 'resync_required') {
          onResyncRequired?.();
          return;
        }
        if (typeof event.eventId === 'number') {
          lastEventIdRef.current = Math.max(lastEventIdRef.current, event.eventId);
        }
        if (event.type && event.type !== 'connected') {
          onEvent?.(event);
        }
      };

      socket.onclose = () => {
        onStatusChange?.('disconnected');
        if (closedByUsRef.current) return;
        const attempt = attemptRef.current++;
        const backoff = Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt) + Math.random() * 300;
        setTimeout(connect, backoff);
      };

      socket.onerror = () => {
        socket.close();
      };
    }

    connect();

    return () => {
      closedByUsRef.current = true;
      socketRef.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    setLastEventId: (id) => {
      lastEventIdRef.current = Math.max(lastEventIdRef.current, id);
    },
  };
}
