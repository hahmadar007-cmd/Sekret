const { Pool } = require('pg');
const { createApp } = require('./app');
const { validName } = require('./chat');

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

// Local lab only. Replace with session middleware when login is merged.
function authenticate(req, res, next) {
  if (!DEMO_TOKEN || req.get('authorization') !== 'Bearer ' + DEMO_TOKEN) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  req.username = DEMO_USER;
  next();
}

const port = numberSetting('PORT', 3000);
const server = createApp({ pool, chat, authenticate }).listen(port, '127.0.0.1', () => {
  console.log('Sekret API listening on 127.0.0.1:' + port);
});
function shutdown() {
  server.close(() => pool.end());
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
