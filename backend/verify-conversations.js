// Called by live.js on its disposable database. Never run on user data.
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { purgeExpired } = require('./conversations');
const db = new Client({ connectionString: process.env.DATABASE_URL });
const password = process.env.TEST_PASSWORD;
const base = 'http://127.0.0.1:' + (process.env.PORT || 3000) + '/api';

async function call(token, path, body, status = 200, headers = {}) {
  const file = Buffer.isBuffer(body);
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': file ? 'application/octet-stream' : 'application/json',
      ...headers,
    },
    body: file ? body : body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (res.status !== status)
    throw Error(
      path +
        ' expected ' +
        status +
        ' got ' +
        res.status +
        ' ' +
        (await res.text()).slice(0, 100),
    );
  if (res.headers.get('content-disposition')) {
    assert.match(res.headers.get('cache-control'), /no-store/);
    return Buffer.from(await res.arrayBuffer());
  }
  return res.json();
}
async function check() {
  assert(password);
  await db.connect();
  const login = async (username) =>
    (await call('', '/auth/login', { username, password })).token;
  await call('', '/auth/register', { username: 'visitor', password }, 201);
  const a = await login('alice'),
    b = await login('bob'),
    c = await login('visitor');
  await call('', '/rooms', null, 401);
  assert.deepEqual((await call(a, '/users/search?q=bo')).users, [
    { username: 'bob' },
  ]);
  const open = (token, username) =>
    fetch(base + '/conversations/private', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username }),
    });
  const results = await Promise.all([open(a, 'bob'), open(b, 'alice')]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
  const [left, right] = await Promise.all(results.map((r) => r.json()));
  assert.equal(left.room.name, right.room.name);
  const dm = '/rooms/' + left.room.name;
  await call(c, dm + '/join', {}, 404);
  await call(c, dm + '/messages', null, 403);
  await call(c, dm + '/messages', { text: 'blocked' }, 403);
  assert(!JSON.stringify(await call(c, '/rooms')).includes(left.room.name));
  const msg = await call(
    a,
    dm + '/messages',
    { text: 'Have you finished the lab?' },
    201,
  );
  const summary = async () =>
    (await call(b, '/rooms')).rooms.find((r) => r.name === left.room.name);
  assert.equal((await summary()).unread, 1);
  assert.equal((await summary()).preview, 'Private message');
  await call(b, dm + '/read', { through: msg.id });
  assert.equal((await summary()).unread, 0);
  console.log(
    'PASS private pair race, username search, isolation, preview and read state',
  );
  const path = '/rooms/os';
  await call(a, '/rooms', { name: 'invalid group' }, 400);
  await call(a, '/rooms', { name: 'os' }, 409);
  await call(c, path + '/join', {});
  await call(c, path + '/leave', {});
  await call(c, path + '/messages', null, 403);
  const file = Buffer.from('%PDF-1.7\n%%EOF');
  const headers = { 'X-Filename': 'notes.pdf', 'X-Lifetime': '30' };
  await call(a, dm + '/items', file, 415, {
    ...headers,
    'X-Filename': '../notes.pdf',
  });
  await call(a, dm + '/items', Buffer.from('wrong'), 415, headers);
  await call(a, dm + '/items', Buffer.alloc(5242881), 413, headers);
  await call(c, dm + '/items', file, 403, headers);
  const attachment = await call(a, dm + '/items', file, 201, headers);
  const download = dm + '/files/' + attachment.id;
  assert.deepEqual(await call(b, download), file);
  await call(c, download, null, 404);
  await call(b, '/rooms/general/files/' + attachment.id, null, 404);
  await call(a, dm + '/items', { text: 'See you in class', ttl: 1 }, 400);
  const timed = await call(
    a,
    dm + '/items',
    { text: 'See you in class', ttl: 30 },
    201,
  );
  const history = (await call(b, dm + '/messages')).messages;
  assert.equal(history.at(-1).caption, 'See you in class');
  assert.equal(history.at(-2).filename, 'notes.pdf');
  assert.equal(
    Date.parse(history.at(-1).expires_at) - Date.parse(timed.created_at),
    30000,
  );
  const ids = [attachment.id, timed.id];
  await db.query(
    "UPDATE messages SET expires_at=now()-interval '1 second' WHERE id=ANY($1)",
    [ids],
  );
  assert.equal((await call(b, dm + '/messages')).messages.length, 1);
  assert.equal((await summary()).unread, 0);
  await call(b, download, null, 404);
  await purgeExpired(db);
  assert.equal(
    (
      await db.query('SELECT 1 FROM shared_items WHERE message_id=ANY($1)', [
        ids,
      ])
    ).rowCount,
    0,
  );
  console.log(
    'PASS leave, file validation, byte-for-byte download, expiry and cascade deletion',
  );
}
async function verify() {
  try {
    await check();
  } finally {
    await db.end();
  }
}
module.exports = { verify };
