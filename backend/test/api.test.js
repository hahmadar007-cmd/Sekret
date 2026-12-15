const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const { createApp } = require('../app');
const { validText } = require('../chat');

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return server.address().port;
}

function frame(value) {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(Buffer.byteLength(value));
  return Buffer.concat([header, Buffer.from(value)]);
}

async function api(t, chat, pool) {
  const app = createApp({ chat, pool, authenticate(req, res, next) {
    req.username = 'alice';
    next();
  } });
  const port = await listen(t, require('node:http').createServer(app));
  return async text => {
    const response = await fetch('http://127.0.0.1:' + port + '/api/rooms/os/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, username: 'mallory' })
    });
    return [response.status, await response.json()];
  };
}

const member = { rowCount: 1, rows: [{ user_id: 1, room_id: 2 }] };
const host = '127.0.0.1';

test('512 byte limit and single-line input', () => {
  assert.ok(validText('😀'.repeat(128)));
  for (const value of ['😀'.repeat(129), '', ' ', 'a\nb', 'a\rb', 'x\0', null]) {
    assert.equal(validText(value), false);
  }
});

test('invalid input and missing membership stop delivery', async t => {
  let queries = 0;
  const post = await api(t, {}, { async query() { queries++; return { rowCount: 0 }; } });
  assert.equal((await post(' '))[0], 400);
  assert.equal(queries, 0);
  assert.equal((await post('hello'))[0], 403);
  assert.equal(queries, 1);
});

for (const mode of ['success', 'timeout', 'closed', 'bad length', 'wrong echo', 'storage failure', 'busy']) {
  test(mode, async t => {
    const commands = [];
    const port = await listen(t, net.createServer(socket => {
      let pending = Buffer.alloc(0);
      socket.on('data', chunk => {
        pending = Buffer.concat([pending, chunk]);
        if (pending.length < 4 || pending.length < 4 + pending.readUInt32BE()) return;
        commands.push(pending.subarray(4).toString());
        pending = Buffer.alloc(0);
        if (mode === 'timeout') return;
        if (mode === 'closed') return socket.end();
        if (mode === 'bad length') return socket.write(Buffer.from([0, 0, 3, 0]));
        if (mode === 'busy') return socket.write(frame('ERR USERNAME_UNAVAILABLE'));
        if (commands.length === 1) {
          const ok = frame('OK USER');
          socket.write(ok.subarray(0, 2));
          setImmediate(() => socket.write(ok.subarray(2)));
        } else if (commands.length === 2) socket.write(frame('OK JOIN os'));
        else socket.write(Buffer.concat([
          frame('MSG os 8 bob other'),
          frame('MSG os 9 alice ' + (mode === 'wrong echo' ? 'other' : 'hi 🌍'))
        ]));
      });
    }));
    const inserts = [];
    const post = await api(t, { host, port, timeoutMs: mode === 'timeout' ? 100 : 1500 }, {
      async query(sql, args) {
        if (sql.includes('SELECT')) return member;
        inserts.push(args);
        if (mode === 'storage failure') throw new Error('private database details');
        return { rows: [{ id: 7 }] };
      }
    });
    const [status, result] = await post('hi 🌍');
    assert.equal(status, { success: 201, timeout: 504, closed: 503, 'bad length': 502,
      'wrong echo': 502, 'storage failure': 503, busy: 409 }[mode]);
    if (mode === 'success' || mode === 'storage failure') {
      assert.deepEqual(commands, ['USER alice', 'JOIN os', 'MSG hi 🌍']);
      assert.deepEqual(inserts, [[2, 1, 'hi 🌍', '9']]);
      if (mode === 'success') assert.equal(result.sequence, '9');
      else assert.deepEqual(result, { error: 'delivered_storage_unconfirmed' });
    } else assert.equal(inserts.length, 0);
  });
}

test('live C daemon and PostgreSQL temporary tables', {
  skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_C_PORT
}, async t => {
  const { Client } = require('pg');
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await db.connect();
  t.after(() => db.end());
  await db.query(`
    CREATE TEMP TABLE users (id int, username text);
    CREATE TEMP TABLE rooms (id int, name text);
    CREATE TEMP TABLE members (user_id int, room_id int);
    CREATE TEMP TABLE messages (id serial, room_id int, user_id int, body text,
      sequence numeric(20), created_at timestamptz DEFAULT now());
    INSERT INTO users VALUES (1, 'alice');
    INSERT INTO rooms VALUES (2, 'os');
    INSERT INTO members VALUES (1, 2);
  `);
  const post = await api(t, { host, port: Number(process.env.TEST_C_PORT), timeoutMs: 3000 }, db);
  const [status, result] = await post("Qasim's test 🌍");
  assert.equal(status, 201, JSON.stringify(result));
  const saved = await db.query('SELECT body, sequence FROM pg_temp.messages WHERE id = $1', [result.id]);
  assert.deepEqual(saved.rows, [{ body: "Qasim's test 🌍", sequence: result.sequence }]);
});
