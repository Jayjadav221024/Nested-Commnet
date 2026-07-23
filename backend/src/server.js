require('dotenv').config();
const http = require('http');
const { createApp } = require('./app');
const { connectDB } = require('./config/db');
const { attachWebSocketServer } = require('./ws/wsServer');

async function main() {
  await connectDB(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/nested_comments');

  const app = createApp();
  const server = http.createServer(app);
  attachWebSocketServer(server);

  const port = process.env.PORT || 4000;
  server.listen(port, () => {
    console.log(`[server] listening on :${port} (REST + WebSocket on /ws)`);
  });
}

main().catch((err) => {
  console.error('[fatal] failed to start server', err);
  process.exit(1);
});
