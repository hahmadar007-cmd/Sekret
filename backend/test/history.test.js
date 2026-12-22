'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { Client } = require('pg');
const { createApp } = require('../app');
const { parsePagination } = require('../routes/history');

const SCHEMA_PATH = path.join(__dirname, '..', 'database', 'schema.sql');
const SEED_PATH = path.join(__dirname, '..', 'database', 'seed.sql');

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return server.address().port;
}

function createAuthMiddleware(username = 'alice') {
  return (req, res, next) => {
    if (req.get('authorization') === 'Bearer valid-test-token') {
      req.username = username;
      return next();
    }
    return res.status(401).json({ error: 'unauthorized' });
  };
}

async function startHistoryApi(t, { pool, authenticate }) {
  const app = createApp({
    pool,
    chat: {},
    authenticate: authenticate || createAuthMiddleware('alice')
  });
  const port = await listen(t, http.createServer(app));
  return async (urlPath, { token = 'valid-test-token' } = {}) => {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const response = await fetch(`http://127.0.0.1:${port}${urlPath}`, { headers });
    return [response.status, await response.json()];
  };
}

function makeFakeHistoryPool({ memberships = [], messages = [], failOn = null } = {}) {
  const memberSet = new Set(memberships.map(([u, r]) => `${u}:${r}`));
  const roomIds = new Map();
  let nextRoomId = 1;
  for (const [, r] of memberships) {
    if (!roomIds.has(r)) roomIds.set(r, String(nextRoomId++));
  }
  for (const m of messages) {
    if (!roomIds.has(m.room)) roomIds.set(m.room, String(nextRoomId++));
  }

  return {
    calls: [],
    async query(sql, params = []) {
      this.calls.push({ sql, params });
      if (sql.includes('FROM members m')) {
        if (failOn === 'membership') {
          throw new Error('postgres://secret:password@127.0.0.1:5432/sekret');
        }
        const [username, room] = params;
        if (!memberSet.has(`${username}:${room}`)) return { rowCount: 0, rows: [] };
        return { rowCount: 1, rows: [{ room_id: roomIds.get(room) }] };
      }

      if (sql.includes('FROM messages msg')) {
        if (failOn === 'messages') {
          throw new Error('ERROR: relation "messages" does not exist');
        }
        const roomId = String(params[0]);
        const hasBefore = sql.includes('msg.id < $2::bigint');
        const before = hasBefore ? BigInt(params[1]) : null;
        const limit = Number(hasBefore ? params[2] : params[1]);

        const rows = messages
          .filter(m => String(roomIds.get(m.room)) === roomId)
          .filter(m => before === null || BigInt(m.id) < before)
          .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : BigInt(b.id) < BigInt(a.id) ? -1 : 0))
          .slice(0, limit)
          .map(m => ({
            id: String(m.id),
            room: m.room,
            username: m.username,
            text: m.text,
            sequence: String(m.sequence),
            created_at: new Date(m.created_at)
          }));

        return { rowCount: rows.length, rows };
      }

      throw new Error(`Unexpected SQL in fake pool: ${sql}`);
    }
  };
}

// ---------------------------------------------------------------------------
// Unit / HTTP API tests (no live PostgreSQL required)
// ---------------------------------------------------------------------------

test('successful history retrieval preserves BIGINT/NUMERIC strings and text field', async t => {
  const pool = makeFakeHistoryPool({
    memberships: [['alice', 'os']],
    messages: [
      {
        id: '9007199254740993',
        room: 'os',
        username: 'alice',
        text: 'First large-id message',
        sequence: '18446744073709551614',
        created_at: '2026-12-15T12:00:00.000Z'
      },
      {
        id: '9007199254740995',
        room: 'os',
        username: 'bob',
        text: 'Second large-id message',
        sequence: '18446744073709551615',
        created_at: '2026-12-15T12:01:00.000Z'
      }
    ]
  });

  const get = await startHistoryApi(t, { pool });
  const [status, body] = await get('/api/rooms/os/messages');

  assert.equal(status, 200);
  assert.deepEqual(body, {
    room: 'os',
    messages: [
      {
        id: '9007199254740993',
        room: 'os',
        username: 'alice',
        text: 'First large-id message',
        sequence: '18446744073709551614',
        created_at: '2026-12-15T12:00:00.000Z'
      },
      {
        id: '9007199254740995',
        room: 'os',
        username: 'bob',
        text: 'Second large-id message',
        sequence: '18446744073709551615',
        created_at: '2026-12-15T12:01:00.000Z'
      }
    ],
    nextCursor: null
  });
  assert.equal(body.messages[0].password_hash, undefined);
  assert.equal(body.messages[0].body, undefined);
  assert.equal(pool.calls.some(c => c.sql.includes('password_hash')), false);
});

test('unauthorized history access and non-member rejection', async t => {
  const pool = makeFakeHistoryPool({ memberships: [['alice', 'os']] });
  const get = await startHistoryApi(t, { pool });

  // Missing authentication header -> 401
  const [noAuthStatus, noAuthBody] = await get('/api/rooms/os/messages', { token: null });
  assert.equal(noAuthStatus, 401);
  assert.deepEqual(noAuthBody, { error: 'unauthorized' });

  // Invalid token -> 401
  const [badAuthStatus, badAuthBody] = await get('/api/rooms/os/messages', { token: 'wrong' });
  assert.equal(badAuthStatus, 401);
  assert.deepEqual(badAuthBody, { error: 'unauthorized' });

  // Authenticated user with invalid username from middleware -> 401
  const getInvalidUser = await startHistoryApi(t, {
    pool,
    authenticate(req, res, next) {
      req.username = 'bad user!';
      next();
    }
  });
  const [invalidUserStatus, invalidUserBody] = await getInvalidUser('/api/rooms/os/messages');
  assert.equal(invalidUserStatus, 401);
  assert.deepEqual(invalidUserBody, { error: 'unauthorized' });

  // Authenticated non-member -> 403
  const [nonMemberStatus, nonMemberBody] = await get('/api/rooms/programming/messages');
  assert.equal(nonMemberStatus, 403);
  assert.deepEqual(nonMemberBody, { error: 'not_a_member' });
});

test('room isolation returns only messages belonging to requested room', async t => {
  const pool = makeFakeHistoryPool({
    memberships: [['alice', 'os'], ['alice', 'general']],
    messages: [
      { id: '1', room: 'os', username: 'alice', text: 'OS only', sequence: '1', created_at: '2026-12-15T10:00:00.000Z' },
      { id: '2', room: 'general', username: 'charlie', text: 'General secret', sequence: '1', created_at: '2026-12-15T10:01:00.000Z' }
    ]
  });

  const get = await startHistoryApi(t, { pool });
  const [status, body] = await get('/api/rooms/os/messages');

  assert.equal(status, 200);
  assert.equal(body.room, 'os');
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].text, 'OS only');
  assert.equal(body.nextCursor, null);
});

test('empty message history returns 200 with empty array and null nextCursor', async t => {
  const pool = makeFakeHistoryPool({ memberships: [['alice', 'os']], messages: [] });
  const get = await startHistoryApi(t, { pool });
  const [status, body] = await get('/api/rooms/os/messages');

  assert.equal(status, 200);
  assert.deepEqual(body, { room: 'os', messages: [], nextCursor: null });
});

test('pagination returns latest page in chronological order with cursor traversal', async t => {
  const messages = Array.from({ length: 5 }, (_, i) => ({
    id: String(i + 1),
    room: 'os',
    username: 'alice',
    text: `msg-${i + 1}`,
    sequence: String(i + 1),
    created_at: `2026-12-15T10:0${i}:00.000Z`
  }));
  const pool = makeFakeHistoryPool({ memberships: [['alice', 'os']], messages });
  const get = await startHistoryApi(t, { pool });

  // Page 1 (latest 2: ids 4, 5)
  const [s1, p1] = await get('/api/rooms/os/messages?limit=2');
  assert.equal(s1, 200);
  assert.deepEqual(p1.messages.map(m => m.id), ['4', '5']);
  assert.equal(p1.nextCursor, '4');

  // Page 2 (ids 2, 3)
  const [s2, p2] = await get(`/api/rooms/os/messages?limit=2&before=${p1.nextCursor}`);
  assert.equal(s2, 200);
  assert.deepEqual(p2.messages.map(m => m.id), ['2', '3']);
  assert.equal(p2.nextCursor, '2');

  // Page 3 (id 1, end of history)
  const [s3, p3] = await get(`/api/rooms/os/messages?limit=2&before=${p2.nextCursor}`);
  assert.equal(s3, 200);
  assert.deepEqual(p3.messages.map(m => m.id), ['1']);
  assert.equal(p3.nextCursor, null);

  // Default limit fetches 51 rows (DEFAULT_LIMIT + 1) to detect nextCursor
  pool.calls.length = 0;
  await get('/api/rooms/os/messages');
  const messageQueryCall = pool.calls.find(c => c.sql.includes('FROM messages msg'));
  assert.equal(messageQueryCall.params[1], 51);
});

test('invalid pagination parameters and room names return 400', async t => {
  const pool = makeFakeHistoryPool({ memberships: [['alice', 'os']] });
  const get = await startHistoryApi(t, { pool });

  const badQueries = [
    '/api/rooms/os/messages?limit=0',
    '/api/rooms/os/messages?limit=-1',
    '/api/rooms/os/messages?limit=101',
    '/api/rooms/os/messages?limit=abc',
    '/api/rooms/os/messages?limit=1.5',
    '/api/rooms/os/messages?limit=',
    '/api/rooms/os/messages?limit=1&limit=2',
    '/api/rooms/os/messages?before=0',
    '/api/rooms/os/messages?before=-5',
    '/api/rooms/os/messages?before=abc',
    '/api/rooms/os/messages?before=9223372036854775808'
  ];

  for (const urlPath of badQueries) {
    const [status, body] = await get(urlPath);
    assert.equal(status, 400, `Expected 400 for ${urlPath}`);
    assert.deepEqual(body, { error: 'invalid_pagination' });
  }

  const [badRoomStatus, badRoomBody] = await get('/api/rooms/invalid%20room!/messages');
  assert.equal(badRoomStatus, 400);
  assert.deepEqual(badRoomBody, { error: 'invalid_room' });

  assert.deepEqual(parsePagination({}), { limit: 50, before: null });
  assert.deepEqual(parsePagination({ limit: '100', before: '9223372036854775807' }), {
    limit: 100,
    before: '9223372036854775807'
  });
});

test('database failure returns 503 without leaking SQL or credentials', async t => {
  for (const failOn of ['membership', 'messages']) {
    const pool = makeFakeHistoryPool({ memberships: [['alice', 'os']], failOn });
    const get = await startHistoryApi(t, { pool });
    const [status, body] = await get('/api/rooms/os/messages');

    assert.equal(status, 503);
    assert.deepEqual(body, { error: 'database_unavailable' });
  }
});

// ---------------------------------------------------------------------------
// PostgreSQL integration tests (isolated disposable schema via TEST_DATABASE_URL)
// ---------------------------------------------------------------------------

test('PostgreSQL schema, seed repeatability, constraints, history API, and INSERT compatibility', {
  skip: !process.env.TEST_DATABASE_URL
}, async t => {
  const schemaName = `test_sekret_${crypto.randomBytes(6).toString('hex')}`;
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await db.connect();

  await db.query(`CREATE SCHEMA "${schemaName}"`);
  await db.query(`SET search_path TO "${schemaName}"`);
  t.after(async () => {
    try {
      await db.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    } finally {
      await db.end();
    }
  });

  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  const seedSql = fs.readFileSync(SEED_PATH, 'utf8');

  // 1. Successful schema creation (and idempotent re-run)
  await db.query(schemaSql);
  await db.query(schemaSql);

  // 2. Successful seed execution
  await db.query(seedSql);
  const countRows = async () => {
    const res = await db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM rooms) AS rooms,
        (SELECT COUNT(*)::int FROM members) AS members,
        (SELECT COUNT(*)::int FROM messages) AS messages
    `);
    return res.rows[0];
  };
  const firstCounts = await countRows();
  assert.deepEqual(firstCounts, { users: 4, rooms: 3, members: 9, messages: 7 });

  // Verify alice is a member of os
  const aliceOs = await db.query(
    `SELECT 1 FROM members m
     JOIN users u ON u.id = m.user_id
     JOIN rooms r ON r.id = m.room_id
     WHERE u.username = 'alice' AND r.name = 'os'`
  );
  assert.equal(aliceOs.rowCount, 1);

  // 3. Repeatable seed execution produces identical counts
  await db.query(seedSql);
  assert.deepEqual(await countRows(), firstCounts);

  // 4. Duplicate username rejection
  await assert.rejects(
    db.query(`INSERT INTO users (username, password_hash) VALUES ('alice', 'hash')`),
    err => err.code === '23505'
  );

  // 5. Duplicate membership rejection
  const ids = await db.query(`
    SELECT
      (SELECT id FROM users WHERE username = 'alice') AS alice_id,
      (SELECT id FROM rooms WHERE name = 'os') AS os_id,
      (SELECT id FROM rooms WHERE name = 'programming') AS programming_id
  `);
  const { alice_id: aliceId, os_id: osId, programming_id: programmingId } = ids.rows[0];

  await assert.rejects(
    db.query('INSERT INTO members (user_id, room_id) VALUES ($1, $2)', [aliceId, osId]),
    err => err.code === '23505'
  );

  // 6. Foreign key enforcement & history preservation on delete
  await assert.rejects(
    db.query(
      `INSERT INTO messages (room_id, user_id, body, sequence) VALUES ($1, $2, 'orphan', 1)`,
      [999999, aliceId]
    ),
    err => err.code === '23503'
  );
  await assert.rejects(
    db.query('DELETE FROM users WHERE id = $1', [aliceId]),
    err => err.code === '23503'
  );
  await assert.rejects(
    db.query('DELETE FROM rooms WHERE id = $1', [osId]),
    err => err.code === '23503'
  );

  // 7. Message length and content constraints (UTF-8 byte length via octet_length)
  const valid512Bytes = '😀'.repeat(128); // 128 * 4 = 512 UTF-8 bytes
  const invalid513Bytes = '😀'.repeat(128) + 'a';
  const insertedEmoji = await db.query(
    `INSERT INTO messages (room_id, user_id, body, sequence)
     VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    [osId, aliceId, valid512Bytes, '1']
  );
  assert.ok(insertedEmoji.rows[0].id);

  await assert.rejects(
    db.query(
      `INSERT INTO messages (room_id, user_id, body, sequence) VALUES ($1, $2, $3, 2)`,
      [osId, aliceId, invalid513Bytes]
    ),
    err => err.code === '23514'
  );
  await assert.rejects(
    db.query(
      `INSERT INTO messages (room_id, user_id, body, sequence) VALUES ($1, $2, '   ', 2)`,
      [osId, aliceId]
    ),
    err => err.code === '23514'
  );
  await assert.rejects(
    db.query(
      `INSERT INTO messages (room_id, user_id, body, sequence) VALUES ($1, $2, E'line1\\nline2', 2)`,
      [osId, aliceId]
    ),
    err => err.code === '23514'
  );
  await assert.rejects(
    db.query(
      `INSERT INTO messages (room_id, user_id, body, sequence) VALUES ($1, $2, 'bad seq', 0)`,
      [osId, aliceId]
    ),
    err => err.code === '23514'
  );

  // 15. Compatibility with Qasim's existing INSERT query & duplicate sequence allowed after restart
  const qasimInsert = await db.query(
    `INSERT INTO messages (room_id, user_id, body, sequence)
     VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    [osId, aliceId, "Qasim's restarted sequence test", '1']
  );
  assert.equal(qasimInsert.rowCount, 1);

  // Live end-to-end history retrieval through Express router against PostgreSQL
  const get = await startHistoryApi(t, { pool: db });
  const [status, body] = await get('/api/rooms/os/messages?limit=2');
  assert.equal(status, 200);
  assert.equal(body.room, 'os');
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[1].text, "Qasim's restarted sequence test");
  assert.equal(body.messages[1].sequence, '1');
  assert.ok(body.nextCursor);

  // Empty room history returns 200 with []
  await db.query('INSERT INTO rooms (name) VALUES ($1)', ['empty_room']);
  await db.query(
    `INSERT INTO members (user_id, room_id)
     SELECT $1, id FROM rooms WHERE name = 'empty_room'`,
    [aliceId]
  );
  const [emptyStatus, emptyBody] = await get('/api/rooms/empty_room/messages');
  assert.equal(emptyStatus, 200);
  assert.deepEqual(emptyBody, { room: 'empty_room', messages: [], nextCursor: null });

  // Non-member access on real DB returns 403
  assert.ok(programmingId);
  const [forbiddenStatus, forbiddenBody] = await get('/api/rooms/programming/messages');
  assert.equal(forbiddenStatus, 403);
  assert.deepEqual(forbiddenBody, { error: 'not_a_member' });
});
