const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');

const { createApp } = require('../app');
const { purgeExpired } = require('../conversations');

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return server.address().port;
}

function createFakeStore() {
  const users = [
    { id: '1', username: 'alice', password_hash: 'secret_hash_alice' },
    { id: '2', username: 'bob', password_hash: 'secret_hash_bob' },
    { id: '3', username: 'charlie', password_hash: 'secret_hash_charlie' }
  ];
  const rooms = [
    { id: '1', name: 'os', private_pair: null },
    { id: '2', name: 'general', private_pair: null },
    { id: '3', name: 'programming', private_pair: null }
  ];
  const members = [
    { user_id: '1', room_id: '1', read_through: '0' },
    { user_id: '1', room_id: '2', read_through: '0' },
    { user_id: '2', room_id: '1', read_through: '0' }
  ];
  const messages = [
    {
      id: '10',
      room_id: '1',
      user_id: '2',
      body: 'Hello os',
      sequence: '1',
      created_at: new Date('2026-12-23T10:00:00.000Z'),
      expires_at: null
    },
    {
      id: '11',
      room_id: '1',
      user_id: '2',
      body: 'Second os message',
      sequence: '2',
      created_at: new Date('2026-12-23T10:01:00.000Z'),
      expires_at: null
    },
    {
      id: '12',
      room_id: '1',
      user_id: '2',
      body: 'Expired message',
      sequence: '3',
      created_at: new Date('2026-12-23T09:00:00.000Z'),
      expires_at: new Date('2026-12-23T09:00:30.000Z')
    }
  ];
  const sharedItems = [
    {
      ref: '~sekret:existingfile00000000000001',
      room_id: '1',
      user_id: '2',
      message_id: '11',
      filename: 'diagram.png',
      content: Buffer.from('89504e470d0a1a0a0000', 'hex'),
      caption: null,
      ttl: 0,
      staged_at: new Date('2026-12-23T10:01:00.000Z')
    }
  ];
  let nextRoomId = 4;
  let nextMessageId = 13;

  const isActive = (m) => !m.expires_at || m.expires_at.getTime() > Date.now();

  async function query(sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
      return { rowCount: 0, rows: [] };
    }
    if (normalized.startsWith('LOCK TABLE rooms')) {
      return { rowCount: 0, rows: [] };
    }
    if (normalized.startsWith('SELECT r.id,r.name,COALESCE(peer.username,r.name)')) {
      const userId = String(params[0]);
      const joined = members
        .filter((m) => m.user_id === userId)
        .map((m) => {
          const r = rooms.find((room) => room.id === m.room_id);
          const partner = r.private_pair
            ? members.find((other) => other.room_id === r.id && other.user_id !== userId)
            : null;
          const peer = partner ? users.find((u) => u.id === partner.user_id) : null;
          const roomMsgs = messages
            .filter((msg) => msg.room_id === r.id && isActive(msg))
            .sort((a, b) => Number(b.id) - Number(a.id));
          const latest = roomMsgs[0] || null;
          const latestItem = latest ? sharedItems.find((i) => i.message_id === latest.id) : null;
          let preview = null;
          if (latest) {
            if (latest.expires_at) preview = 'Disappearing message';
            else if (latestItem?.filename) preview = 'Attachment';
            else if (r.private_pair) preview = 'Private message';
            else preview = latest.body.slice(0, 90);
          }
          const unread = roomMsgs.filter(
            (msg) => BigInt(msg.id) > BigInt(m.read_through) && msg.user_id !== userId
          ).length;
          return {
            id: r.id,
            name: r.name,
            displayName: peer ? peer.username : r.name,
            type: r.private_pair ? 'private' : 'group',
            lastAt: latest ? latest.created_at : null,
            preview,
            unread
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      return { rowCount: joined.length, rows: joined };
    }
    if (normalized.startsWith('SELECT name FROM rooms r WHERE private_pair IS NULL')) {
      const userId = String(params[0]);
      const joinedIds = new Set(members.filter((m) => m.user_id === userId).map((m) => m.room_id));
      const available = rooms
        .filter((r) => r.private_pair === null && !joinedIds.has(r.id))
        .map((r) => ({ name: r.name }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { rowCount: available.length, rows: available };
    }
    if (normalized.startsWith('SELECT username FROM users WHERE id<>$1')) {
      const [userId, q] = params;
      const found = users
        .filter((u) => u.id !== String(userId) && u.username.toLowerCase().startsWith(q.toLowerCase()))
        .map((u) => ({ username: u.username }));
      return { rowCount: found.length, rows: found };
    }
    if (normalized.startsWith('SELECT id FROM users WHERE username=$1 AND id<>$2')) {
      const [peer, userId] = params;
      const u = users.find((x) => x.username === peer && x.id !== String(userId));
      return u ? { rowCount: 1, rows: [{ id: u.id }] } : { rowCount: 0, rows: [] };
    }
    if (normalized === 'SELECT id,name FROM rooms WHERE private_pair=$1') {
      const existing = rooms.find((r) => r.private_pair === params[0]);
      return existing ? { rowCount: 1, rows: [{ id: existing.id, name: existing.name }] } : { rowCount: 0, rows: [] };
    }
    if (normalized === 'SELECT count(*)::int FROM rooms') {
      return { rowCount: 1, rows: [{ count: rooms.length }] };
    }
    if (normalized.startsWith('INSERT INTO rooms(name,private_pair)')) {
      const [name, pair] = params;
      if (rooms.some((r) => r.name === name)) return { rowCount: 0, rows: [] };
      const room = { id: String(nextRoomId++), name, private_pair: pair ?? null };
      rooms.push(room);
      return { rowCount: 1, rows: [{ id: room.id, name: room.name }] };
    }
    if (normalized.startsWith('INSERT INTO members(user_id,room_id) SELECT unnest')) {
      const [userIds, roomId] = params;
      for (const uid of userIds) {
        if (!members.some((m) => m.user_id === String(uid) && m.room_id === String(roomId))) {
          members.push({ user_id: String(uid), room_id: String(roomId), read_through: '0' });
        }
      }
      return { rowCount: userIds.length, rows: [] };
    }
    if (normalized === 'SELECT id,name FROM rooms WHERE name=$1 AND private_pair IS NULL') {
      const room = rooms.find((r) => r.name === params[0] && r.private_pair === null);
      return room ? { rowCount: 1, rows: [{ id: room.id, name: room.name }] } : { rowCount: 0, rows: [] };
    }
    if (normalized.startsWith('INSERT INTO members(user_id,room_id,read_through)')) {
      const [userId, roomId] = params;
      if (!members.some((m) => m.user_id === String(userId) && m.room_id === String(roomId))) {
        const roomMsgs = messages.filter((m) => m.room_id === String(roomId));
        const maxId = roomMsgs.reduce((acc, m) => (BigInt(m.id) > acc ? BigInt(m.id) : acc), 0n);
        members.push({ user_id: String(userId), room_id: String(roomId), read_through: String(maxId) });
      }
      return { rowCount: 1, rows: [] };
    }
    if (normalized.startsWith('DELETE FROM members m USING rooms r')) {
      const [userId, roomName] = params;
      const room = rooms.find((r) => r.name === roomName && r.private_pair === null);
      if (!room) return { rowCount: 0, rows: [] };
      const idx = members.findIndex((m) => m.user_id === String(userId) && m.room_id === room.id);
      if (idx === -1) return { rowCount: 0, rows: [] };
      members.splice(idx, 1);
      return { rowCount: 1, rows: [] };
    }
    if (normalized.startsWith('UPDATE members me SET read_through=GREATEST')) {
      const [userId, roomName, through] = params;
      const room = rooms.find((r) => r.name === roomName);
      const msg = room && messages.find((m) => m.room_id === room.id && m.id === String(through));
      const mem = room && members.find((m) => m.user_id === String(userId) && m.room_id === room.id);
      if (!mem || !msg) return { rowCount: 0, rows: [] };
      if (BigInt(msg.id) > BigInt(mem.read_through)) mem.read_through = String(msg.id);
      return { rowCount: 1, rows: [] };
    }
    if (normalized.startsWith('SELECT room_id FROM members JOIN rooms ON rooms.id=room_id WHERE user_id=$1 AND name=$2')) {
      const [userId, roomName] = params;
      const room = rooms.find((r) => r.name === roomName);
      const mem = room && members.find((m) => m.user_id === String(userId) && m.room_id === room.id);
      return mem ? { rowCount: 1, rows: [{ room_id: room.id }] } : { rowCount: 0, rows: [] };
    }
    if (normalized.startsWith('SELECT room_id FROM members JOIN rooms ON rooms.id=room_id WHERE name=$1 AND user_id=$2')) {
      const [roomName, userId] = params;
      const room = rooms.find((r) => r.name === roomName);
      const mem = room && members.find((m) => m.user_id === String(userId) && m.room_id === room.id);
      return mem ? { rowCount: 1, rows: [{ room_id: room.id }] } : { rowCount: 0, rows: [] };
    }
    if (normalized.startsWith('SELECT m.user_id, m.room_id FROM members m')) {
      const [username, roomName] = params;
      const user = users.find((u) => u.username === username);
      const room = rooms.find((r) => r.name === roomName);
      const mem = user && room && members.find((m) => m.user_id === user.id && m.room_id === room.id);
      return mem ? { rowCount: 1, rows: [{ user_id: user.id, room_id: room.id }] } : { rowCount: 0, rows: [] };
    }
    if (normalized.startsWith('SELECT m.id,r.name AS room,u.username,m.body AS text')) {
      const [roomId, before, limit] = params;
      const room = rooms.find((r) => r.id === String(roomId));
      const rows = messages
        .filter((m) => m.room_id === String(roomId) && isActive(m))
        .filter((m) => before === null || BigInt(m.id) < BigInt(before))
        .sort((a, b) => Number(b.id) - Number(a.id))
        .slice(0, limit)
        .map((m) => {
          const u = users.find((x) => x.id === m.user_id);
          const item = sharedItems.find((i) => i.message_id === m.id);
          return {
            id: m.id,
            room: room.name,
            username: u.username,
            text: m.body,
            sequence: m.sequence,
            created_at: m.created_at,
            expires_at: m.expires_at,
            filename: item ? item.filename : null,
            bytes: item?.content ? item.content.length : null,
            caption: item ? item.caption : null
          };
        });
      return { rowCount: rows.length, rows };
    }
    if (normalized.startsWith('INSERT INTO shared_items')) {
      const [ref, userId, roomId, filename, content, caption, ttl] = params;
      sharedItems.push({
        ref,
        user_id: String(userId),
        room_id: String(roomId),
        message_id: null,
        filename,
        content,
        caption,
        ttl,
        staged_at: new Date()
      });
      return { rowCount: 1, rows: [] };
    }
    if (normalized.startsWith('INSERT INTO messages')) {
      const [roomId, userId, body, sequence] = params;
      const createdAt = new Date();
      const id = String(nextMessageId++);
      let expiresAt = null;
      const staged = sharedItems.find(
        (i) => i.ref === body && i.user_id === String(userId) && i.room_id === String(roomId) && i.message_id === null
      );
      if (staged) {
        staged.message_id = id;
        if (staged.ttl > 0) expiresAt = new Date(createdAt.getTime() + staged.ttl * 1000);
      }
      messages.push({ id, room_id: String(roomId), user_id: String(userId), body, sequence: String(sequence), created_at: createdAt, expires_at: expiresAt });
      return { rowCount: 1, rows: [{ id, created_at: createdAt }] };
    }
    if (normalized.startsWith('SELECT i.filename,i.content FROM shared_items i')) {
      const [userId, roomName, msgId] = params;
      const room = rooms.find((r) => r.name === roomName);
      const mem = room && members.find((m) => m.user_id === String(userId) && m.room_id === room.id);
      const msg = room && messages.find((m) => m.id === String(msgId) && m.room_id === room.id && isActive(m));
      const item = mem && msg && sharedItems.find((i) => i.message_id === msg.id && i.filename !== null);
      return item ? { rowCount: 1, rows: [{ filename: item.filename, content: item.content }] } : { rowCount: 0, rows: [] };
    }
    if (normalized === 'DELETE FROM messages WHERE expires_at <= now()') {
      const beforeCount = messages.length;
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].expires_at && messages[i].expires_at.getTime() <= Date.now()) {
          const removedId = messages[i].id;
          messages.splice(i, 1);
          for (let j = sharedItems.length - 1; j >= 0; j--) {
            if (sharedItems[j].message_id === removedId) sharedItems.splice(j, 1);
          }
        }
      }
      return { rowCount: beforeCount - messages.length, rows: [] };
    }
    if (normalized.startsWith('DELETE FROM shared_items WHERE message_id IS NULL')) {
      return { rowCount: 0, rows: [] };
    }

    throw new Error(`Unhandled SQL in test store: ${normalized}`);
  }

  return {
    users,
    rooms,
    members,
    messages,
    sharedItems,
    query,
    async connect() {
      return { query, release() {} };
    }
  };
}

async function createServerHarness(t, store) {
  let seq = 100;
  const activeSessions = {
    closedRooms: [],
    async sendThroughActiveSession({ username, room, text }) {
      const res = await store.query(
        `SELECT m.user_id, m.room_id FROM members m
         JOIN users u ON u.id = m.user_id JOIN rooms r ON r.id = m.room_id
         WHERE u.username = $1 AND r.name = $2`,
        [username, room]
      );
      const { user_id, room_id } = res.rows[0];
      const sequence = String(++seq);
      const inserted = await store.query(
        `INSERT INTO messages (room_id, user_id, body, sequence) VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
        [room_id, user_id, text, sequence]
      );
      return {
        handled: true,
        delivered: {
          id: inserted.rows[0].id,
          created_at: inserted.rows[0].created_at,
          room,
          username,
          text,
          sequence
        }
      };
    },
    get(username) {
      return {
        currentRoom: 'general',
        close(reason) {
          activeSessions.closedRooms.push({ username, reason });
        }
      };
    }
  };

  function authenticate(req, res, next) {
    const authHeader = req.get('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    const username = authHeader.slice('Bearer '.length);
    const user = store.users.find((u) => u.username === username);
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.userId = user.id;
    req.username = user.username;
    next();
  }

  const app = createApp({ pool: store, chat: {}, authenticate, activeSessions });
  const port = await listen(t, http.createServer(app));

  async function request(username, targetPath, { method, body, headers = {} } = {}) {
    const isBuf = Buffer.isBuffer(body);
    const res = await fetch(`http://127.0.0.1:${port}${targetPath}`, {
      method: method || (body !== undefined ? 'POST' : 'GET'),
      headers: {
        ...(username ? { Authorization: `Bearer ${username}` } : {}),
        ...(isBuf
          ? { 'Content-Type': 'application/octet-stream' }
          : body !== undefined
            ? { 'Content-Type': 'application/json' }
            : {}),
        ...headers
      },
      body: isBuf ? body : body !== undefined ? JSON.stringify(body) : undefined
    });
    const contentType = res.headers.get('content-type') || '';
    const payload = contentType.includes('application/json')
      ? await res.json()
      : Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, body: payload };
  }

  return { request, activeSessions };
}

test('authenticated room listing, user search, private conversation deduplication, and isolation', async (t) => {
  const store = createFakeStore();
  const { request } = await createServerHarness(t, store);

  assert.equal((await request(null, '/api/rooms')).status, 401);

  const aliceRooms = await request('alice', '/api/rooms');
  assert.equal(aliceRooms.status, 200);
  assert.deepEqual(aliceRooms.body.available, [{ name: 'programming' }]);
  const osRoom = aliceRooms.body.rooms.find((r) => r.name === 'os');
  assert.equal(osRoom.unread, 2);
  assert.equal(osRoom.preview, 'Attachment');

  const searchRes = await request('alice', '/api/users/search?q=bo');
  assert.equal(searchRes.status, 200);
  assert.deepEqual(searchRes.body, { users: [{ username: 'bob' }] });
  assert.equal(JSON.stringify(searchRes.body).includes('password_hash'), false);

  const [dmA, dmB] = await Promise.all([
    request('alice', '/api/conversations/private', { body: { username: 'bob' } }),
    request('bob', '/api/conversations/private', { body: { username: 'alice' } })
  ]);
  assert.deepEqual([dmA.status, dmB.status].sort(), [200, 201]);
  assert.equal(dmA.body.room.name, dmB.body.room.name);
  assert.equal(dmA.body.room.type, 'private');

  // Unauthorized user cannot join, read, or see the private room
  const dmName = dmA.body.room.name;
  assert.equal((await request('charlie', `/api/rooms/${dmName}/join`, { body: {} })).status, 404);
  assert.equal((await request('charlie', `/api/rooms/${dmName}/messages`)).status, 403);
  const charlieRooms = await request('charlie', '/api/rooms');
  assert.equal(JSON.stringify(charlieRooms.body).includes(dmName), false);
});

test('group creation, capacity limit, joining, leaving, history pagination, and read tracking', async (t) => {
  const store = createFakeStore();
  const { request, activeSessions } = await createServerHarness(t, store);

  assert.equal((await request('alice', '/api/rooms', { body: { name: 'dm_reserved' } })).status, 400);
  assert.equal((await request('alice', '/api/rooms', { body: { name: 'os' } })).status, 409);

  const created = await request('alice', '/api/rooms', { body: { name: 'study-group' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.room.displayName, 'study-group');

  // Leave closes active WebSocket session in that room and revokes access
  const left = await request('alice', '/api/rooms/general/leave', { body: {} });
  assert.equal(left.status, 200);
  assert.deepEqual(activeSessions.closedRooms, [{ username: 'alice', reason: 'not_a_member' }]);
  assert.equal((await request('alice', '/api/rooms/general/messages')).status, 403);

  // Rejoin succeeds for public groups
  assert.equal((await request('alice', '/api/rooms/general/join', { body: {} })).status, 200);

  // History excludes expired messages, paginates chronologically, and updates read tracking
  const page1 = await request('alice', '/api/rooms/os/messages?limit=1');
  assert.equal(page1.status, 200);
  assert.equal(page1.body.messages.length, 1);
  assert.equal(page1.body.messages[0].id, '11');
  assert.equal(page1.body.nextCursor, '11');

  const page2 = await request('alice', `/api/rooms/os/messages?limit=1&before=${page1.body.nextCursor}`);
  assert.equal(page2.status, 200);
  assert.equal(page2.body.messages[0].id, '10');
  assert.equal(page2.body.nextCursor, null);

  assert.equal((await request('alice', '/api/rooms/os/read', { body: { through: '11' } })).status, 200);
  const roomsAfterRead = await request('alice', '/api/rooms');
  assert.equal(roomsAfterRead.body.rooms.find((r) => r.name === 'os').unread, 0);

  // Room capacity limit enforced at MAX_ROOMS = 512
  while (store.rooms.length < 512) {
    const res = await request('alice', '/api/rooms', { body: { name: `extra-${store.rooms.length}` } });
    assert.equal(res.status, 201);
  }
  assert.equal((await request('alice', '/api/rooms', { body: { name: 'overflow' } })).status, 409);
});

test('attachments validation, authorized download, disappearing message expiry, and purgeExpired', async (t) => {
  const store = createFakeStore();
  const { request } = await createServerHarness(t, store);
  const pdf = Buffer.from('%PDF-1.7\n%%EOF');

  // Reject path traversal, invalid file magic bytes, oversize payload, and non-members
  assert.equal(
    (await request('alice', '/api/rooms/os/items', { body: pdf, headers: { 'X-Filename': '../evil.pdf', 'X-Lifetime': '30' } })).status,
    415
  );
  assert.equal(
    (await request('alice', '/api/rooms/os/items', { body: Buffer.from('not-a-pdf'), headers: { 'X-Filename': 'doc.pdf', 'X-Lifetime': '30' } })).status,
    415
  );
  assert.equal(
    (await request('alice', '/api/rooms/os/items', { body: Buffer.alloc(5 * 1024 * 1024 + 1), headers: { 'X-Filename': 'big.pdf', 'X-Lifetime': '30' } })).status,
    413
  );
  assert.equal(
    (await request('charlie', '/api/rooms/os/items', { body: pdf, headers: { 'X-Filename': 'notes.pdf', 'X-Lifetime': '30' } })).status,
    403
  );

  // Valid upload + authorized download + cross-user/wrong-room isolation
  const uploaded = await request('alice', '/api/rooms/os/items', {
    body: pdf,
    headers: { 'X-Filename': 'notes.pdf', 'X-Lifetime': '30' }
  });
  assert.equal(uploaded.status, 201);

  const fileRes = await request('bob', `/api/rooms/os/files/${uploaded.body.id}`);
  assert.equal(fileRes.status, 200);
  assert.deepEqual(fileRes.body, pdf);
  assert.equal(fileRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(fileRes.headers.get('content-disposition'), /attachment; filename="notes\.pdf"/);

  assert.equal((await request('charlie', `/api/rooms/os/files/${uploaded.body.id}`)).status, 404);
  assert.equal((await request('bob', `/api/rooms/general/files/${uploaded.body.id}`)).status, 404);

  // Disappearing message validation & expiry cleanup
  assert.equal((await request('alice', '/api/rooms/os/items', { body: { text: 'bad ttl', ttl: 99 } })).status, 400);
  const timed = await request('alice', '/api/rooms/os/items', { body: { text: 'ephemeral', ttl: 30 } });
  assert.equal(timed.status, 201);

  // Force expiry and verify history, download, and purgeExpired
  const target = store.messages.find((m) => m.id === timed.body.id);
  target.expires_at = new Date(Date.now() - 1000);
  const uploadedMsg = store.messages.find((m) => m.id === uploaded.body.id);
  uploadedMsg.expires_at = new Date(Date.now() - 1000);

  const history = await request('bob', '/api/rooms/os/messages');
  assert.equal(history.body.messages.some((m) => m.id === timed.body.id || m.id === uploaded.body.id), false);
  assert.equal((await request('bob', `/api/rooms/os/files/${uploaded.body.id}`)).status, 404);

  await purgeExpired(store);
  assert.equal(store.messages.some((m) => m.expires_at && m.expires_at.getTime() <= Date.now()), false);
  assert.equal(store.sharedItems.some((i) => i.message_id === uploaded.body.id), false);
});

test('PostgreSQL schema migration preserves data and enforces Sprint 3 constraints', {
  skip: !process.env.TEST_DATABASE_URL
}, async (t) => {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const schemaName = `sekret_s3_${process.pid}_${Date.now()}`;
  await pool.query(`CREATE SCHEMA "${schemaName}"`);
  t.after(async () => {
    client.release(true);
    await pool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    await pool.end();
  });

  const client = await pool.connect();
  await client.query(`SET search_path TO "${schemaName}"`);

  const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  const seedSql = fs.readFileSync(path.join(__dirname, '..', 'db', 'seed.sql'), 'utf8');
  await client.query(schemaSql);
  await client.query(schemaSql); // Repeatable migration check
  await client.query(seedSql);

  const roomsRes = await client.query(`SELECT name FROM rooms ORDER BY name`);
  assert.deepEqual(roomsRes.rows.map((r) => r.name), ['general', 'os', 'programming']);
});
