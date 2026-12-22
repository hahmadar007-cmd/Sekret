const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const bcrypt = require('bcryptjs');

const { createApp } = require('../app');
const {
  BCRYPT_COST,
  SEED_USERS,
  SEED_ROOMS,
  SEED_MEMBERSHIPS,
  SAMPLE_MESSAGES,
  resolveSeedPasswords,
  seedDatabase
} = require('../database/seed');

const SCHEMA_SQL_PATH = path.join(__dirname, '..', 'database', 'schema.sql');
const SEED_SQL_PATH = path.join(__dirname, '..', 'database', 'seed.sql');

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return server.address().port;
}

function createAuthMiddleware(username = 'alice') {
  return (req, res, next) => {
    if (!username) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    req.username = username;
    next();
  };
}

async function startHistoryApi(t, { pool, username = 'alice', chat = {} }) {
  const app = createApp({
    pool,
    chat,
    authenticate: createAuthMiddleware(username)
  });
  const port = await listen(t, http.createServer(app));
  return async (targetPath, options = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${targetPath}`, options);
    const body = await response.json();
    return { status: response.status, body };
  };
}

function createMemoryPool(initialMessages = []) {
  const users = new Map([
    ['alice', { id: '1', username: 'alice' }],
    ['bob', { id: '2', username: 'bob' }],
    ['charlie', { id: '3', username: 'charlie' }],
    ['qasim', { id: '4', username: 'qasim' }]
  ]);
  const rooms = new Map([
    ['os', { id: '1', name: 'os' }],
    ['general', { id: '2', name: 'general' }],
    ['programming', { id: '3', name: 'programming' }],
    ['empty_room', { id: '4', name: 'empty_room' }]
  ]);
  const memberships = new Set([
    'alice:os',
    'alice:general',
    'alice:empty_room',
    'bob:os',
    'bob:programming',
    'charlie:general',
    'charlie:programming',
    'qasim:os',
    'qasim:general',
    'qasim:programming'
  ]);
  const messages = [...initialMessages];

  return {
    queries: [],
    async query(sql, params = []) {
      this.queries.push({ sql, params });
      if (sql.includes('FROM members m')) {
        const [username, room] = params;
        if (!memberships.has(`${username}:${room}`)) {
          return { rowCount: 0, rows: [] };
        }
        return {
          rowCount: 1,
          rows: [{ user_id: users.get(username).id, room_id: rooms.get(room).id }]
        };
      }
      if (sql.includes('FROM messages m')) {
        const [roomId, before, limit] = params;
        const roomName = [...rooms.values()].find((r) => r.id === String(roomId))?.name;
        const filtered = messages
          .filter((msg) => msg.room === roomName)
          .filter((msg) => before === null || BigInt(msg.id) < BigInt(before))
          .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : BigInt(b.id) < BigInt(a.id) ? -1 : 0))
          .slice(0, limit);
        return { rowCount: filtered.length, rows: filtered };
      }
      throw new Error(`Unexpected SQL in mock pool: ${sql}`);
    }
  };
}

test('schema.sql and seed.sql contain required non-destructive definitions', () => {
  const schemaSql = fs.readFileSync(SCHEMA_SQL_PATH, 'utf8');
  const seedSql = fs.readFileSync(SEED_SQL_PATH, 'utf8');

  for (const table of ['users', 'rooms', 'members', 'messages']) {
    assert.match(schemaSql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
  }
  assert.match(schemaSql, /octet_length\(body\) BETWEEN 1 AND 512/);
  assert.match(schemaSql, /PRIMARY KEY \(user_id, room_id\)/);
  assert.match(schemaSql, /ON DELETE RESTRICT/);
  assert.match(schemaSql, /ON messages \(room_id, id DESC\)/);
  assert.match(schemaSql, /ON members \(room_id, user_id\)/);
  assert.doesNotMatch(schemaSql, /UNIQUE\s*\(\s*room_id\s*,\s*sequence\s*\)/i);

  assert.doesNotMatch(seedSql, /\bDROP\s+DATABASE\b/i);
  assert.doesNotMatch(seedSql, /\bTRUNCATE\b/i);
  assert.doesNotMatch(seedSql, /\bDELETE\s+FROM\b/i);
  for (const user of SEED_USERS) {
    assert.match(seedSql, new RegExp(`'${user}'`));
  }
  for (const room of SEED_ROOMS) {
    assert.match(seedSql, new RegExp(`'${room}'`));
  }
});

test('seed.js hashes passwords with bcryptjs cost 12 from env vars and is repeatable', async () => {
  const env = { SEED_DEFAULT_PASSWORD: 'dev-only-test-password-123' };
  const resolved = resolveSeedPasswords(env);
  assert.deepEqual(Object.keys(resolved), SEED_USERS);

  const statements = [];
  const mockDb = {
    async query(sql, params) {
      statements.push({ sql, params });
      return { rowCount: 1, rows: [] };
    }
  };

  await seedDatabase(mockDb, { env });

  const userInserts = statements.filter((s) => s.sql.includes('INSERT INTO users'));
  assert.equal(userInserts.length, SEED_USERS.length);
  for (const insert of userInserts) {
    const hash = insert.params[1];
    assert.match(hash, /^\$2[ab]\$12\$/);
    assert.equal(await bcrypt.compare(env.SEED_DEFAULT_PASSWORD, hash), true);
  }

  const roomInserts = statements.filter((s) => s.sql.includes('INSERT INTO rooms'));
  assert.equal(roomInserts.length, SEED_ROOMS.length);

  const memberInserts = statements.filter((s) => s.sql.includes('INSERT INTO members'));
  assert.equal(memberInserts.length, SEED_MEMBERSHIPS.length);

  const messageInserts = statements.filter((s) => s.sql.includes('INSERT INTO messages'));
  assert.equal(messageInserts.length, SAMPLE_MESSAGES.length);
});

test('successful history retrieval preserves chronological order, BIGINT/NUMERIC strings, and omits secrets', async (t) => {
  const pool = createMemoryPool([
    {
      id: '9007199254740993',
      room: 'os',
      username: 'alice',
      text: 'First message',
      sequence: '18446744073709551614',
      created_at: new Date('2026-12-15T12:00:00.000Z'),
      password_hash: 'should_never_be_returned'
    },
    {
      id: '9007199254740995',
      room: 'os',
      username: 'bob',
      text: 'Second message',
      sequence: '18446744073709551615',
      created_at: new Date('2026-12-15T12:01:00.000Z')
    },
    {
      id: '9007199254740996',
      room: 'general',
      username: 'charlie',
      text: 'General room only',
      sequence: '1',
      created_at: new Date('2026-12-15T12:02:00.000Z')
    }
  ]);

  const request = await startHistoryApi(t, { pool, username: 'alice' });
  const { status, body } = await request('/api/rooms/os/messages');

  assert.equal(status, 200);
  assert.equal(body.room, 'os');
  assert.equal(body.nextCursor, null);
  assert.deepEqual(body.messages, [
    {
      id: '9007199254740993',
      room: 'os',
      username: 'alice',
      text: 'First message',
      sequence: '18446744073709551614',
      created_at: '2026-12-15T12:00:00.000Z'
    },
    {
      id: '9007199254740995',
      room: 'os',
      username: 'bob',
      text: 'Second message',
      sequence: '18446744073709551615',
      created_at: '2026-12-15T12:01:00.000Z'
    }
  ]);
  for (const msg of body.messages) {
    assert.equal('password_hash' in msg, false);
    assert.equal('body' in msg, false);
  }
});

test('unauthorized access returns 401 and non-member returns 403', async (t) => {
  const pool = createMemoryPool();

  const unauthReq = await startHistoryApi(t, { pool, username: null });
  const unauthRes = await unauthReq('/api/rooms/os/messages');
  assert.equal(unauthRes.status, 401);
  assert.deepEqual(unauthRes.body, { error: 'unauthorized' });

  const nonMemberReq = await startHistoryApi(t, { pool, username: 'charlie' });
  const nonMemberRes = await nonMemberReq('/api/rooms/os/messages');
  assert.equal(nonMemberRes.status, 403);
  assert.deepEqual(nonMemberRes.body, { error: 'not_a_member' });
});

test('empty message history returns 200 with empty array and null nextCursor', async (t) => {
  const pool = createMemoryPool();
  const request = await startHistoryApi(t, { pool, username: 'alice' });
  const { status, body } = await request('/api/rooms/empty_room/messages');
  assert.equal(status, 200);
  assert.deepEqual(body, {
    room: 'empty_room',
    messages: [],
    nextCursor: null
  });
});

test('cursor pagination returns latest slice in chronological order and walks backward cleanly', async (t) => {
  const seeded = [10, 20, 30, 40, 50].map((id, idx) => ({
    id: String(id),
    room: 'os',
    username: 'alice',
    text: `msg-${id}`,
    sequence: String(idx + 1),
    created_at: new Date(`2026-12-15T12:0${idx}:00.000Z`)
  }));
  const pool = createMemoryPool(seeded);
  const request = await startHistoryApi(t, { pool, username: 'alice' });

  const page1 = await request('/api/rooms/os/messages?limit=2');
  assert.equal(page1.status, 200);
  assert.deepEqual(page1.body.messages.map((m) => m.id), ['40', '50']);
  assert.equal(page1.body.nextCursor, '40');

  const page2 = await request(`/api/rooms/os/messages?limit=2&before=${page1.body.nextCursor}`);
  assert.equal(page2.status, 200);
  assert.deepEqual(page2.body.messages.map((m) => m.id), ['20', '30']);
  assert.equal(page2.body.nextCursor, '20');

  const page3 = await request(`/api/rooms/os/messages?limit=2&before=${page2.body.nextCursor}`);
  assert.equal(page3.status, 200);
  assert.deepEqual(page3.body.messages.map((m) => m.id), ['10']);
  assert.equal(page3.body.nextCursor, null);
});

test('invalid room names and pagination parameters return 400', async (t) => {
  const pool = createMemoryPool();
  const request = await startHistoryApi(t, { pool, username: 'alice' });

  const invalidPaths = [
    '/api/rooms/bad!room/messages',
    '/api/rooms/os/messages?limit=0',
    '/api/rooms/os/messages?limit=-5',
    '/api/rooms/os/messages?limit=101',
    '/api/rooms/os/messages?limit=abc',
    '/api/rooms/os/messages?limit=10.5',
    '/api/rooms/os/messages?limit=10&limit=20',
    '/api/rooms/os/messages?before=0',
    '/api/rooms/os/messages?before=-1',
    '/api/rooms/os/messages?before=notanumber',
    '/api/rooms/os/messages?before=9223372036854775808'
  ];

  for (const target of invalidPaths) {
    const res = await request(target);
    assert.equal(res.status, 400, `Expected 400 for ${target}, got ${res.status}`);
  }
  assert.equal(pool.queries.length, 0);
});

test('database failures return 503 without leaking SQL or connection credentials', async (t) => {
  const failingPool = {
    async query() {
      throw new Error('password authentication failed for postgres://secret:pass@db.internal:5432/sekret SELECT * FROM users');
    }
  };
  const request = await startHistoryApi(t, { pool: failingPool, username: 'alice' });
  const { status, body } = await request('/api/rooms/os/messages');

  assert.equal(status, 503);
  assert.deepEqual(body, { error: 'database_unavailable' });
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes('postgres://'), false);
  assert.equal(serialized.includes('SELECT'), false);
  assert.equal(serialized.includes('secret'), false);
});

test('GET history coexists with POST /api/rooms/:room/messages', async (t) => {
  const pool = createMemoryPool();
  const request = await startHistoryApi(t, { pool, username: 'charlie' });

  const getRes = await request('/api/rooms/os/messages');
  assert.equal(getRes.status, 200);
  assert.equal(getRes.body.room, 'os');

  const postRes = await request('/api/rooms/os/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: ' ' })
  });
  assert.equal(postRes.status, 400);
  assert.deepEqual(postRes.body, { error: 'invalid_message' });
});

test('PostgreSQL integration: schema, repeatable seed, constraints, Qasim INSERT, and history API', {
  skip: !process.env.TEST_DATABASE_URL
}, async (t) => {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const schemaName = `sekret_test_${process.pid}_${Date.now()}`;

  await pool.query(`CREATE SCHEMA "${schemaName}"`);
  t.after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    await pool.end();
  });

  // Scope all pool connections to the isolated disposable schema without touching shared tables.
  const isolatedPool = {
    async query(sql, params) {
      const client = await pool.connect();
      try {
        await client.query(`SET search_path TO "${schemaName}"`);
        return await client.query(sql, params);
      } finally {
        client.release();
      }
    },
    async connect() {
      const client = await pool.connect();
      await client.query(`SET search_path TO "${schemaName}"`);
      return client;
    },
    totalCount: 1
  };

  // 1. Successful schema creation
  const schemaSql = fs.readFileSync(SCHEMA_SQL_PATH, 'utf8');
  await isolatedPool.query(schemaSql);

  const tablesRes = await isolatedPool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename`,
    [schemaName]
  );
  assert.deepEqual(
    tablesRes.rows.map((r) => r.tablename),
    ['members', 'messages', 'rooms', 'users']
  );

  // 2. Successful seed execution & 3. Repeatable seed execution
  const seedEnv = { SEED_DEFAULT_PASSWORD: 'test-dev-password-1234' };
  await seedDatabase(isolatedPool, { env: seedEnv });
  await seedDatabase(isolatedPool, { env: seedEnv });

  const counts = await isolatedPool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM users) AS users,
      (SELECT COUNT(*)::int FROM rooms) AS rooms,
      (SELECT COUNT(*)::int FROM members) AS members,
      (SELECT COUNT(*)::int FROM messages) AS messages
  `);
  assert.deepEqual(counts.rows[0], {
    users: SEED_USERS.length,
    rooms: SEED_ROOMS.length,
    members: SEED_MEMBERSHIPS.length,
    messages: SAMPLE_MESSAGES.length
  });

  const aliceRow = await isolatedPool.query(
    `SELECT password_hash FROM users WHERE username = 'alice'`
  );
  assert.equal(await bcrypt.compare(seedEnv.SEED_DEFAULT_PASSWORD, aliceRow.rows[0].password_hash), true);

  // 4. Duplicate username rejection
  await assert.rejects(
    isolatedPool.query(
      `INSERT INTO users (username, password_hash) VALUES ('alice', 'hash')`
    ),
    (err) => err.code === '23505'
  );

  // 5. Duplicate membership rejection
  await assert.rejects(
    isolatedPool.query(
      `INSERT INTO members (user_id, room_id)
       SELECT u.id, r.id FROM users u, rooms r WHERE u.username = 'alice' AND r.name = 'os'`
    ),
    (err) => err.code === '23505'
  );

  // 6. Foreign key enforcement (missing parent & ON DELETE RESTRICT preserving message history)
  await assert.rejects(
    isolatedPool.query(
      `INSERT INTO messages (room_id, user_id, body, sequence) VALUES (999999, 999999, 'hi', 1)`
    ),
    (err) => err.code === '23503'
  );
  await assert.rejects(
    isolatedPool.query(`DELETE FROM users WHERE username = 'alice'`),
    (err) => err.code === '23503'
  );

  // 7. Message length constraints (512 UTF-8 bytes allowed, 513 rejected)
  const osIds = await isolatedPool.query(
    `SELECT u.id AS user_id, r.id AS room_id
     FROM users u, rooms r
     WHERE u.username = 'alice' AND r.name = 'os'`
  );
  const { user_id: aliceId, room_id: osId } = osIds.rows[0];

  const maxUtf8 = '😀'.repeat(128); // 512 UTF-8 bytes
  await isolatedPool.query(
    `INSERT INTO messages (room_id, user_id, body, sequence) VALUES ($1, $2, $3, $4)`,
    [osId, aliceId, maxUtf8, '100']
  );

  await assert.rejects(
    isolatedPool.query(
      `INSERT INTO messages (room_id, user_id, body, sequence) VALUES ($1, $2, $3, $4)`,
      [osId, aliceId, maxUtf8 + 'a', '101']
    ),
    (err) => err.code === '23514'
  );

  // 15. Compatibility with Qasim's existing INSERT query + sequence reset after C restart
  const qasimInsert1 = await isolatedPool.query(
    `INSERT INTO messages (room_id, user_id, body, sequence)
     VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    [osId, aliceId, 'Qasim insert compatibility', '1']
  );
  assert.ok(qasimInsert1.rows[0].id);

  const qasimInsert2 = await isolatedPool.query(
    `INSERT INTO messages (room_id, user_id, body, sequence)
     VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    [osId, aliceId, 'After C server restart seq=1', '1']
  );
  assert.notEqual(qasimInsert1.rows[0].id, qasimInsert2.rows[0].id);

  // 8-12. End-to-end history retrieval, room isolation, empty room, and pagination
  const aliceReq = await startHistoryApi(t, { pool: isolatedPool, username: 'alice' });
  const charlieReq = await startHistoryApi(t, { pool: isolatedPool, username: 'charlie' });

  const forbidden = await charlieReq('/api/rooms/os/messages');
  assert.equal(forbidden.status, 403);

  const page1 = await aliceReq('/api/rooms/os/messages?limit=2');
  assert.equal(page1.status, 200);
  assert.equal(page1.body.messages.length, 2);
  assert.equal(page1.body.messages[1].text, 'After C server restart seq=1');
  assert.ok(page1.body.nextCursor);

  const page2 = await aliceReq(`/api/rooms/os/messages?limit=2&before=${page1.body.nextCursor}`);
  assert.equal(page2.status, 200);
  assert.equal(page2.body.messages.length, 2);
  assert.ok(BigInt(page2.body.messages[1].id) < BigInt(page1.body.messages[0].id));

  // Empty room test
  await isolatedPool.query(`INSERT INTO rooms (name) VALUES ('quiet_room')`);
  await isolatedPool.query(
    `INSERT INTO members (user_id, room_id)
     SELECT u.id, r.id FROM users u, rooms r WHERE u.username = 'alice' AND r.name = 'quiet_room'`
  );
  const emptyRes = await aliceReq('/api/rooms/quiet_room/messages');
  assert.equal(emptyRes.status, 200);
  assert.deepEqual(emptyRes.body, {
    room: 'quiet_room',
    messages: [],
    nextCursor: null
  });

  // Verify BCRYPT_COST constant remains 12
  assert.equal(BCRYPT_COST, 12);
});
