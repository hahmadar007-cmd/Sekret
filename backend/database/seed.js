const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const BCRYPT_COST = 12;

const SEED_USERS = ['alice', 'bob', 'charlie', 'qasim'];
const SEED_ROOMS = ['os', 'general', 'programming'];
const SEED_MEMBERSHIPS = [
  ['alice', 'os'],
  ['alice', 'general'],
  ['bob', 'os'],
  ['bob', 'programming'],
  ['charlie', 'general'],
  ['charlie', 'programming'],
  ['qasim', 'os'],
  ['qasim', 'general'],
  ['qasim', 'programming']
];

const SAMPLE_MESSAGES = [
  {
    room: 'os',
    username: 'alice',
    body: 'Welcome to the os room!',
    sequence: '1',
    createdAt: '2026-12-15T12:00:00.000Z'
  },
  {
    room: 'os',
    username: 'bob',
    body: 'C server epoll loop and room state look good.',
    sequence: '2',
    createdAt: '2026-12-15T12:01:00.000Z'
  },
  {
    room: 'os',
    username: 'qasim',
    body: 'PostgreSQL persistence and HTTP API are ready.',
    sequence: '3',
    createdAt: '2026-12-15T12:02:00.000Z'
  },
  {
    room: 'general',
    username: 'alice',
    body: 'Hello everyone in general.',
    sequence: '1',
    createdAt: '2026-12-15T12:03:00.000Z'
  },
  {
    room: 'general',
    username: 'charlie',
    body: 'Good luck with Sprint 2 testing!',
    sequence: '2',
    createdAt: '2026-12-15T12:04:00.000Z'
  },
  {
    room: 'programming',
    username: 'bob',
    body: 'Remember to keep C payloads within 512 UTF-8 bytes.',
    sequence: '1',
    createdAt: '2026-12-15T12:05:00.000Z'
  },
  {
    room: 'programming',
    username: 'qasim',
    body: 'Use parameterized SQL queries across all endpoints.',
    sequence: '2',
    createdAt: '2026-12-15T12:06:00.000Z'
  }
];

function resolveSeedPasswords(env = process.env) {
  const fallback = env.SEED_DEFAULT_PASSWORD;
  const passwords = {};
  for (const username of SEED_USERS) {
    const envName = `SEED_${username.toUpperCase()}_PASSWORD`;
    const value = env[envName] || fallback;
    if (typeof value !== 'string' || value.length < 8 || Buffer.byteLength(value) > 72) {
      throw new Error(
        `Set ${envName} or SEED_DEFAULT_PASSWORD (8-72 UTF-8 bytes) before running seed.js`
      );
    }
    passwords[username] = value;
  }
  return passwords;
}

async function hashUserPasswords(passwords) {
  const hashed = [];
  for (const username of SEED_USERS) {
    const password = passwords[username];
    if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
      throw new Error(`Invalid seed password length for ${username} (expected 8-72 UTF-8 bytes)`);
    }
    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    hashed.push({ username, passwordHash });
  }
  return hashed;
}

async function runSeedQueries(client, userHashes, includeSampleMessages) {
  await client.query('BEGIN');
  try {
    for (const { username, passwordHash } of userHashes) {
      await client.query(
        `INSERT INTO users (username, password_hash)
         VALUES ($1, $2)
         ON CONFLICT (username) DO UPDATE
           SET password_hash = EXCLUDED.password_hash`,
        [username, passwordHash]
      );
    }

    for (const roomName of SEED_ROOMS) {
      await client.query(
        `INSERT INTO rooms (name)
         VALUES ($1)
         ON CONFLICT (name) DO NOTHING`,
        [roomName]
      );
    }

    for (const [username, roomName] of SEED_MEMBERSHIPS) {
      await client.query(
        `INSERT INTO members (user_id, room_id)
         SELECT u.id, r.id
         FROM users u
         JOIN rooms r ON r.name = $2
         WHERE u.username = $1
         ON CONFLICT (user_id, room_id) DO NOTHING`,
        [username, roomName]
      );
    }

    if (includeSampleMessages) {
      for (const msg of SAMPLE_MESSAGES) {
        await client.query(
          `INSERT INTO messages (room_id, user_id, body, sequence, created_at)
           SELECT r.id, u.id, $3, $4::numeric(20, 0), $5::timestamptz
           FROM rooms r
           JOIN users u ON u.username = $2
           WHERE r.name = $1
             AND NOT EXISTS (
               SELECT 1
               FROM messages m
               WHERE m.room_id = r.id
                 AND m.user_id = u.id
                 AND m.sequence = $4::numeric(20, 0)
                 AND m.body = $3
             )`,
          [msg.room, msg.username, msg.body, msg.sequence, msg.createdAt]
        );
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

async function seedDatabase(db, options = {}) {
  const passwords = options.passwords || resolveSeedPasswords(options.env || process.env);
  const includeSampleMessages = options.includeSampleMessages !== false;
  const userHashes = await hashUserPasswords(passwords);

  const isPool = typeof db.connect === 'function' && typeof db.totalCount === 'number';
  if (isPool) {
    const client = await db.connect();
    try {
      await runSeedQueries(client, userHashes, includeSampleMessages);
    } finally {
      client.release();
    }
    return;
  }

  await runSeedQueries(db, userHashes, includeSampleMessages);
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Set DATABASE_URL before running seed.js');
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await seedDatabase(pool);
    console.log('Seed data applied successfully');
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = {
  BCRYPT_COST,
  SEED_USERS,
  SEED_ROOMS,
  SEED_MEMBERSHIPS,
  SAMPLE_MESSAGES,
  resolveSeedPasswords,
  seedDatabase
};
