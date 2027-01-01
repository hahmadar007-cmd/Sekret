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
  const nacl = require('tweetnacl');
  const alice = nacl.box.keyPair(),
    bob = nacl.box.keyPair(),
    nonce = nacl.randomBytes(24);
  const plaintext = 'Have you finished the lab?';
  const sealed = nacl.box(
    Buffer.from(plaintext),
    nonce,
    bob.publicKey,
    alice.secretKey,
  );
  const wire = 's4:' + Buffer.concat([nonce, sealed]).toString('base64');
  await call(a, dm + '/messages', { text: plaintext }, 400);
  const msg = await call(a, dm + '/messages', { text: wire }, 201);
  const row = (
    await db.query('SELECT body FROM messages WHERE id=$1', [msg.id])
  ).rows[0];
  assert.equal(row.body, wire);
  assert(!row.body.includes(plaintext));
  const encoded = Buffer.from(row.body.slice(3), 'base64');
  assert.equal(
    Buffer.from(
      nacl.box.open(
        encoded.subarray(24),
        encoded.subarray(0, 24),
        alice.publicKey,
        bob.secretKey,
      ),
    ).toString(),
    plaintext,
  );
  assert.equal(
    nacl.box.open(sealed, nonce, alice.publicKey, nacl.box.keyPair().secretKey),
    null,
  );
  sealed[0] ^= 1;
  assert.equal(
    nacl.box.open(sealed, nonce, alice.publicKey, bob.secretKey),
    null,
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
  const fileKey = nacl.randomBytes(32);
  const fileName = 'private.txt',
    clear = Buffer.from('private lab handout');
  const details = Buffer.from(
    JSON.stringify([
      fileName,
      Buffer.from(fileKey).toString('base64'),
      clear.length,
    ]),
  );
  const metaNonce = nacl.randomBytes(24);
  const meta =
    's4:' +
    Buffer.concat([
      metaNonce,
      nacl.box(details, metaNonce, bob.publicKey, alice.secretKey),
    ]).toString('base64');
  const create = () =>
    call(a, dm + '/transfers', { meta, size: clear.length, ttl: 30 }, 201);
  const cancelled = await create();
  await call(a, dm + '/transfers/' + cancelled.ref + '/cancel', {});
  await call(a, dm + '/transfers/' + cancelled.ref + '/finish', {}, 409);
  const { ref } = await create(),
    root = dm + '/transfers/' + ref;
  const n = nacl.randomBytes(24);
  const chunk = Buffer.concat([
    n,
    nacl.secretbox(Buffer.concat([Buffer.alloc(4), clear]), n, fileKey),
  ]);
  const digest = require('node:crypto')
    .createHash('sha256')
    .update(chunk)
    .digest('hex');
  await call(a, root + '/part/0', chunk, 400, { 'X-Digest': 'incorrect' });
  await call(a, root + '/part/0', chunk, 200, { 'X-Digest': digest });
  await call(b, root + '/part/0', null, 404);
  const confirmed = await call(a, root + '/finish', {}, 201);
  await call(c, root + '/part/0', null, 403);
  const received = await call(b, root + '/part/0');
  const stored = (
    await db.query(
      'SELECT body,meta,data FROM messages m JOIN transfers t ON m.id=t.message_id JOIN parts USING(ref) WHERE m.id=$1',
      [confirmed.id],
    )
  ).rows[0];
  assert.equal(stored.body, ref);
  assert.equal(stored.meta, meta);
  assert.deepEqual(stored.data, chunk);
  assert(!stored.data.includes(clear));
  const unboxed = nacl.box.open(
    Buffer.from(meta.slice(3), 'base64').subarray(24),
    metaNonce,
    alice.publicKey,
    bob.secretKey,
  );
  const [name, partSecret] = JSON.parse(Buffer.from(unboxed).toString());
  assert.equal(name, fileName);
  assert.deepEqual(
    Buffer.from(
      nacl.secretbox.open(
        received.subarray(24),
        received.subarray(0, 24),
        Buffer.from(partSecret, 'base64'),
      ),
    ).subarray(4),
    clear,
  );
  await db.query(
    "UPDATE messages SET expires_at=now()-interval '1 second' WHERE id=$1",
    [confirmed.id],
  );
  await call(b, root + '/part/0', null, 404);
  await purgeExpired(db);
  assert.equal(
    (await db.query('SELECT data FROM parts WHERE ref=$1', [ref])).rowCount,
    0,
  );
  console.log(
    'PASS encrypted attachment, digest validation, cancellation, authorization, expiration and cascade purge',
  );
  const path = '/rooms/os';
  await call(a, '/rooms', { name: 'invalid group' }, 400);
  await call(a, '/rooms', { name: 'os' }, 409);
  await call(c, path + '/join', {});
  await call(c, path + '/leave', {});
  await call(c, path + '/messages', null, 403);
  await call(a, path + '/join', {});
  await call(b, path + '/join', {});
  await call(a, dm + '/items', Buffer.from('%PDF-1.7'), 400, {
    'X-Filename': 'notes.pdf',
  });
  const file = Buffer.from('%PDF-1.7\n%%EOF');
  const headers = { 'X-Filename': 'notes.pdf', 'X-Lifetime': '30' };
  await call(a, path + '/items', file, 415, {
    ...headers,
    'X-Filename': '../notes.pdf',
  });
  await call(a, path + '/items', Buffer.from('wrong'), 415, headers);
  await call(a, path + '/items', Buffer.alloc(5242881), 413, headers);
  await call(c, path + '/items', file, 403, headers);
  const attachment = await call(a, path + '/items', file, 201, headers);
  const download = path + '/files/' + attachment.id;
  assert.deepEqual(await call(b, download), file);
  await call(c, download, null, 404);
  await call(b, '/rooms/general/files/' + attachment.id, null, 404);
  await call(a, path + '/items', { text: 'See you in class', ttl: 1 }, 400);
  const timed = await call(
    a,
    path + '/items',
    { text: 'See you in class', ttl: 30 },
    201,
  );
  const history = (await call(b, path + '/messages')).messages;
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
  assert.equal((await call(b, path + '/messages')).messages.length, 0);
  assert.equal((await summary()).unread, 0);
  await call(b, download, null, 404);
  // Use real simultaneous requests, then compare durable cursor order with C.
  const sent = [];
  for (let round = 0; round < 5; round++) {
    const pair = await Promise.all([a, b].map((token, i) =>
      call(token, path + '/messages', { text: 'race-' + round + '-' + i }, 201)));
    sent.push(...pair);
  }
  const orderedRows = (await call(a, path + '/messages')).messages;
  const expected = sent.sort((x, y) => Number(x.sequence) - Number(y.sequence));
  assert.equal(new Set(expected.map(m => m.sequence)).size, 10);
  assert.deepEqual(orderedRows.map(m => m.text), expected.map(m => m.text));
  console.log('PASS concurrent senders, database cursor order matches C');
  const secret = await call(c, '/auth/recovery-code', { password });
  const reset = {
    username: 'visitor',
    code: secret.code,
    password: password + '2',
  };
  await call('', '/auth/recover', reset);
  await call(c, '/auth/me', null, 401);
  await call('', '/auth/recover', reset, 400);
  await call(b, '/auth/logout', {});
  await call(b, '/auth/me', null, 401);
  console.log(
    'PASS ciphertext round trip, wrong recipient, tampering, single use recovery and logout',
  );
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
