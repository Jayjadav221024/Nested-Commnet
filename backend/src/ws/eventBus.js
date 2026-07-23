/**
 * eventBus.js
 * ----------------------------------------------------------------------------
 * Tracks a bounded in-memory ring buffer of recent events (each carrying its
 * server-assigned eventId) so that a reconnecting client can ask "give me
 * everything since eventId N" and get exactly the events it missed, instead
 * of a full re-fetch or a polling fallback.
 *
 * Trade-off (documented in README): this buffer is in-memory and bounded
 * (MAX_BUFFER). If a client is offline longer than it takes to push
 * MAX_BUFFER events, it falls back to a normal REST re-sync (re-fetch first
 * page + rebuild tree) rather than replaying WS events — we tell the client
 * this explicitly via a `resync_required` message so it never silently
 * shows stale data. A production system at larger scale would persist the
 * event log (e.g. a capped Mongo collection or Redis stream) instead of
 * keeping it in process memory.
 */

const MAX_BUFFER = 500;
const buffer = []; // [{ eventId, type, payload }]
const subscribers = new Set(); // Set<WebSocket>

function publish(event) {
  buffer.push(event);
  if (buffer.length > MAX_BUFFER) buffer.shift();
  const message = JSON.stringify(event);
  for (const socket of subscribers) {
    if (socket.readyState === socket.OPEN) socket.send(message);
  }
}

function subscribe(socket) {
  subscribers.add(socket);
  return () => subscribers.delete(socket);
}

// Returns { events, resyncRequired }. If the client's lastEventId is older
// than anything we still have buffered, resyncRequired is true.
function getMissedEvents(lastEventId) {
  if (!Number.isFinite(lastEventId)) return { events: [], resyncRequired: false };
  const oldestBuffered = buffer.length ? buffer[0].eventId : null;
  if (oldestBuffered !== null && lastEventId < oldestBuffered - 1) {
    return { events: [], resyncRequired: true };
  }
  return { events: buffer.filter((e) => e.eventId > lastEventId), resyncRequired: false };
}

module.exports = { publish, subscribe, getMissedEvents };
