'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

const BCRYPT_COST = 12;
const PLACEHOLDER_HASH = '!DISABLED-SEED-ACCOUNT-RUN-SEED-JS!';

const SEED_USERS = [
  { username: 'alice', envVar: 'SEED_PASSWORD_ALICE' },
  { username: 'bob', envVar: 'SEED_PASSWORD_BOB' },
  { username: 'charlie', envVar: 'SEED_PASSWORD_CHARLIE' },
  { username: 'qasim', envVar: 'SEED_PASSWORD_QASIM' }
];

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

const SEED_MESSAGES = [
  ['os', 'alice', 'Welcome to the OS Lab room!', '1', '2026-12-15T10:00:00.000Z'],
  ['os', 'bob', 'Thanks Alice, testing the C server framing now.', '2', '2026-12-15T10:01:00.000Z'],
  ['os', 'qasim', 'Confirmed: POST /api/rooms/os/messages persisted cleanly.', '3', '2026-12-15T10:02:00.000Z'],
  ['general', 'alice', 'Sprint 2 PostgreSQL schema is ready for review.', '1', '2026-12-15T10:05:00.000Z'],
  ['general', 'charlie', 'Looks great, let us verify history pagination next.', '2', '2026-12-15T10:06:00.000Z'],
  ['programming', 'bob', 'Remember C sequence numbers reset on daemon restart.', '1', '2026-12-15T10:10:00.000Z'],
  ['programming', 'charlie', 'Right, always paginate using the PostgreSQL message id.', '2', '2026-12-15T10:11:00.000Z']
];

function loadPasswordsFromEnv(env = process.env) {
  const shared = env.SEED_DEV_PASSWORD;
  const passwords = {};
  const missing = [];
  for (const { username, envVar } of SEED_USERS) {
    const value = env[envVar] || shared;
    if (!value || typeof value !== 'string') {
      missing.push(envVar);
    } else {
      passwords[username] = value;
    }
  }
  if (missing.length) {
    throw new Error(
      `Missing development password environment variable(s): ${missing.join(', ')} (or set SEED_DEV_PASSWORD).`
    );
  }
  return passwords;
}

function loadBcrypt() {
  try {
    return require('bcryptjs');
  } catch {
    throw new Error('bcryptjs is required for seed.js. Install it with: npm install bcryptjs');
  }
}

async function seedDatabase({ pool, bcrypt, passwords, updatePasswords = false }) {
  for (const { username } of SEED_USERS) {
    const passwordHash = await bcrypt.hash(passwords[username], BCRYPT_COST);
    if (updatePasswords) {
      await pool.query(
        `INSERT INTO users (username, password_hash)
         VALUES ($1, $2)
         ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [username, passwordHash]
      );
    } else {
      await pool.query(
        `INSERT INTO users (username, password_hash)
         VALUES ($1, $2)
         ON CONFLICT (username) DO UPDATE
         SET password_hash = EXCLUDED.password_hash
         WHERE users.password_hash = $3`,
        [username, passwordHash, PLACEHOLDER_HASH]
      );
    }
  }

  for (const name of SEED_ROOMS) {
    await pool.query(
      'INSERT INTO rooms (name) VALUES ($1) ON CONFLICT (name) DO NOTHING',
      [name]
    );
  }

  for (const [username, roomName] of SEED_MEMBERSHIPS) {
    await pool.query(
      `INSERT INTO members (user_id, room_id)
       SELECT u.id, r.id
       FROM users u
       JOIN rooms r ON r.name = $2
       WHERE u.username = $1
       ON CONFLICT (user_id, room_id) DO NOTHING`,
      [username, roomName]
    );
  }

  for (const [roomName, username, body, sequence, createdAt] of SEED_MESSAGES) {
    await pool.query(
      `INSERT INTO messages (room_id, user_id, body, sequence, created_at)
       SELECT r.id, u.id, $3, $4::numeric(20,0), $5::timestamptz
       FROM rooms r
       JOIN users u ON u.username = $2
       WHERE r.name = $1
         AND NOT EXISTS (
           SELECT 1
           FROM messages m
           WHERE m.room_id = r.id
             AND m.user_id = u.id
             AND m.body = $3
             AND m.sequence = $4::numeric(20,0)
             AND m.created_at = $5::timestamptz
         )`,
      [roomName, username, body, sequence, createdAt]
    );
  }
}

async function runCli() {
  const { DATABASE_URL, SEED_UPDATE_PASSWORDS } = process.env;
  if (!DATABASE_URL) {
    throw new Error('Set DATABASE_URL before running database/seed.js');
  }
  const passwords = loadPasswordsFromEnv(process.env);
  const bcrypt = loadBcrypt();
  const pool = new Pool({
    connectionString: DATABASE_URL,
    connectionTimeoutMillis: 2500,
    statement_timeout: 10000,
    query_timeout: 12000
  });
  try {
    await seedDatabase({
      pool,
      bcrypt,
      passwords,
      updatePasswords: SEED_UPDATE_PASSWORDS === 'true'
    });
    console.log('Seed completed successfully (users, rooms, memberships, sample messages).');
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  runCli().catch(err => {
    console.error('Seed failed:', err.message);
    process.exitCode = 1;
  });
}

module.exports = {
  BCRYPT_COST,
  PLACEHOLDER_HASH,
  SEED_USERS,
  SEED_ROOMS,
  SEED_MEMBERSHIPS,
  SEED_MESSAGES,
  loadPasswordsFromEnv,
  seedDatabase,
  seedSqlPath: path.join(__dirname, 'seed.sql'),
  readSeedSql: () => fs.readFileSync(path.join(__dirname, 'seed.sql'), 'utf8')
};
