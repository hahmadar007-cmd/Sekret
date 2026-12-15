const { Pool } = require('pg');
const { createApp } = require('./app');
const { validName } = require('./chat');
const { attachWebSocketServer } = require('./websocket/gateway');
const { ActiveSessionRegistry } = require('./websocket/connection');

function numberSetting(name, fallback) {
  const n = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('Invalid ' + name);
  return n;
}

const { DATABASE_URL, DEMO_TOKEN, DEMO_USER } = process.env;
if (!DATABASE_URL) throw new Error('Set DATABASE_URL');
if (DEMO_TOKEN && (!validName(DEMO_USER) || DEMO_TOKEN.length < 32)) {
  throw new Error('Provide a valid DEMO_USER and at least 32 characters for DEMO_TOKEN');
}
const pool = new Pool({
  connectionString: DATABASE_URL,
  connectionTimeoutMillis: 2500,
  statement_timeout: 3000,
  query_timeout: 4000
});
pool.on('error', () => console.error('PostgreSQL connection lost'));

const chat = {
  host: process.env.C_HOST || '127.0.0.1',
  port: numberSetting('C_PORT', 5555),
  timeoutMs: numberSetting('C_TIMEOUT_MS', 3000)
};

// Prefer Muzammil's auth module when present; otherwise use the lab DEMO_TOKEN substitute.
// Do not implement a second JWT system here.
let verifyToken;
try {
  ({ verifyToken } = require('./auth'));
  if (typeof verifyToken !== 'function') {
    throw new Error('auth.verifyToken is not a function');
  }
} catch {
  verifyToken = async (token) => {
    if (!DEMO_TOKEN || typeof token !== 'string' || token !== DEMO_TOKEN) {
      throw new Error('Invalid or expired token');
    }
    const result = await pool.query(
      'SELECT id, username FROM users WHERE username = $1 LIMIT 1',
      [DEMO_USER]
    );
    if (!result.rowCount) {
      throw new Error('Demo user is not present in the database');
    }
    return {
      userId: String(result.rows[0].id),
      username: result.rows[0].username
    };
  };
}

// Local lab only. Replace with session middleware when login is merged.
function authenticate(req, res, next) {
  if (!DEMO_TOKEN || req.get('authorization') !== 'Bearer ' + DEMO_TOKEN) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  req.username = DEMO_USER;
  next();
}

const activeSessions = new ActiveSessionRegistry();
const port = numberSetting('PORT', 3000);
const app = createApp({ pool, chat, authenticate, activeSessions });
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
  tcpPort: chat.port
});

function shutdown() {
  Promise.resolve(gateway.close())
    .catch(() => {})
    .finally(() => {
      server.close(() => pool.end());
    });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
