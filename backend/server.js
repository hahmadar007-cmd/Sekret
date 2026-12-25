const { Pool } = require('pg');
const { createApp } = require('./app');
const { createAuth } = require('./auth');
const { attachWebSocketServer } = require('./websocket/gateway');
const { ActiveSessionRegistry } = require('./websocket/connection');

function numberSetting(name, fallback) {
  const n = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(n) || n < 1 || n > 65535)
    throw new Error('Invalid ' + name);
  return n;
}

const { DATABASE_URL, JWT_SECRET } = process.env;
if (!DATABASE_URL) throw new Error('Set DATABASE_URL');
const pool = new Pool({
  connectionString: DATABASE_URL,
  connectionTimeoutMillis: 2500,
  statement_timeout: 3000,
  query_timeout: 4000,
});
pool.on('error', () => console.error('PostgreSQL connection lost'));

const chat = {
  host: process.env.C_HOST || '127.0.0.1',
  port: numberSetting('C_PORT', 5555),
  timeoutMs: numberSetting('C_TIMEOUT_MS', 3000),
};

const { verifyToken, authenticate, routes } = createAuth(pool, JWT_SECRET);

const activeSessions = new ActiveSessionRegistry();
const port = numberSetting('PORT', 3000);
const app = createApp({ pool, chat, authenticate, activeSessions, routes });
const server = app.listen(port, '127.0.0.1', () => {
  console.log('Sekret API listening on 127.0.0.1:' + port);
  console.log('WebSocket gateway available at ws://127.0.0.1:' + port + '/ws');
});

const gateway = attachWebSocketServer({
  server,
  pool,
  chat,
  verifyToken,
  activeSessions,
  tcpHost: chat.host,
  tcpPort: chat.port,
});

const { purgeExpired } = require('./conversations');
const cleanup = () =>
  purgeExpired(pool).catch(() => console.error('Expiry cleanup failed'));
cleanup();
const cleanupTimer = setInterval(cleanup, 60000);
cleanupTimer.unref();

function shutdown() {
  clearInterval(cleanupTimer);
  Promise.resolve(gateway.close())
    .catch(() => {})
    .finally(() => {
      server.close(() => pool.end());
    });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
