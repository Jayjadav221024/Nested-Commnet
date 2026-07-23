const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const { subscribe, getMissedEvents } = require('./eventBus');

// Attaches a WebSocket server to an existing HTTP server. Handles:
//  - optional auth (token passed as ?token= query param; anonymous = read-only viewer)
//  - "resume" message: client sends { type: 'resume', lastEventId } right after
//    connecting (fresh connect or reconnect) and receives every event it missed.
function attachWebSocketServer(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  wss.on('connection', (socket, req) => {
    let userId = null;
    try {
      const url = new URL(req.url, 'http://localhost');
      const token = url.searchParams.get('token');
      if (token) {
        const payload = jwt.verify(token, process.env.JWT_SECRET);
        userId = payload.sub;
      }
    } catch (_err) {
      // invalid token on a socket just means "treat as anonymous viewer"
    }

    const unsubscribe = subscribe(socket);
    socket.send(JSON.stringify({ type: 'connected', userId }));

    socket.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch (_err) {
        return;
      }
      if (msg.type === 'resume') {
        const { events, resyncRequired } = getMissedEvents(Number(msg.lastEventId));
        if (resyncRequired) {
          socket.send(JSON.stringify({ type: 'resync_required' }));
        } else {
          for (const event of events) socket.send(JSON.stringify(event));
        }
      }
    });

    socket.on('close', unsubscribe);
    socket.on('error', unsubscribe);
  });

  return wss;
}

module.exports = { attachWebSocketServer };
