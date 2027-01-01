const { Client } = require('pg');
const { readFileSync } = require('node:fs');

async function init() {
  if (!process.env.DATABASE_URL) throw Error('Set DATABASE_URL');
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    for (const file of ['schema.sql', 'seed.sql']) {
      await db.query(readFileSync(__dirname + '/' + file, 'utf8'));
    }
    console.log('Schema and rooms ready');
  } finally {
    await db.end();
  }
}
init().catch((error) => {
  console.error('Database setup failed', error.code || 'unknown');
  process.exitCode = 1;
});
