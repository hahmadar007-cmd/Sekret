// Run against a dedicated, empty local test database.
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const WebSocket = require('ws');
const base = 'http://127.0.0.1:' + (process.env.PORT || 3000);
const path = '/api/rooms/general/messages';
const password = process.env.TEST_PASSWORD;
assert(password, 'Set TEST_PASSWORD for test users alice and bob');
const db = new Client({ connectionString: process.env.DATABASE_URL });
const clients = [];
async function api(url, status, token, body) {
  const res = await fetch(base + url, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + (token || ''),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data.error));
  console.log(
    res.status,
    body ? 'POST' : 'GET ',
    url,
    data.user?.username || data.error || '',
  );
  return data;
}
const receive = async (ws) =>
  JSON.parse(
    (await once(ws, 'message', { signal: AbortSignal.timeout(5000) }))[0],
  );
async function join(token) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  clients.push(ws);
  await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
  for (const [payload, type] of [
    [{ type: 'auth', token }, 'auth_ok'],
    [{ type: 'join', room: 'general' }, 'joined'],
  ]) {
    const reply = receive(ws);
    ws.send(JSON.stringify(payload));
    assert.equal((await reply).type, type);
  }
  return ws;
}
async function run() {
  await db.connect();
  const mode = process.argv[2] || 'send';
  const login = async (username) =>
    (await api('/api/auth/login', 200, null, { username, password })).token;
  if (mode === 'send') {
    for (const username of ['alice', 'bob'])
      await api('/api/auth/register', 201, null, { username, password });
    await api(path, 401);
    const a = await login('alice'),
      b = await login('bob');
    await api('/api/rooms/os/messages', 403, a);
    const alice = await join(a),
      bob = await join(b);
    const both = Promise.all([receive(alice), receive(bob)]);
    alice.send(
      JSON.stringify({ type: 'message', text: 'Is the server online?' }),
    );
    const [echo, copy] = await both;
    assert.equal(copy.text, 'Is the server online?');
    assert.equal(echo.sequence, copy.sequence);
    console.log('WS   alice to bob    #' + copy.sequence, copy.text);
    const reply = receive(alice);
    const saved = await api(path, 201, b, { text: 'Yes, I can read you.' });
    assert.equal((await reply).text, saved.text);
    console.log('WS   bob to alice    #' + saved.sequence, saved.text);
  } else if (mode === 'offline') {
    await api(path, 503, await login('alice'), { text: 'Offline check' });
  } else assert.equal(mode, 'restart');
  const token = await login('alice');
  const rows = (
    await db.query(`SELECT id,body,sequence FROM messages
      WHERE room_id=(SELECT id FROM rooms WHERE name='general') ORDER BY id`)
  ).rows;
  assert.deepEqual(
    rows.map((r) => r.body),
    ['Is the server online?', 'Yes, I can read you.'],
  );
  const last = await api(path + '?limit=1', 200, token);
  const prev = await api(
    path + '?before=' + last.nextCursor + '&limit=1',
    200,
    token,
  );
  assert.deepEqual(
    [...prev.messages, ...last.messages].map((m) => ({
      id: m.id,
      body: m.text,
      sequence: String(m.sequence),
    })),
    rows,
  );
  for (const r of rows)
    console.log(
      'SQL  id ' + r.id + '   sequence ' + r.sequence + '   ' + r.body,
    );
  console.log('PASS', mode);
}
run()
  .finally(() => {
    clients.forEach((ws) => ws.terminate());
    return db.end();
  })
  .then(() => {
    // Use the same disposable stack and test accounts as the CI smoke run.
    if (!process.argv[2]) return require('./verify-conversations').verify();
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
