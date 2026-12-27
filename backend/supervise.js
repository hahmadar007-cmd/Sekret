// One replica only. Do not proxy to two independent C room registries.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { randomBytes } = require('node:crypto');
const children = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 6000).unref();
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
function launch(cmd, args, env, critical = true) {
  if (stopping) throw Error('Stopping');
  const child = spawn(cmd, args, {
    env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  children.add(child);
  child.once('error', () => stop(1));
  child.once('exit', () => {
    children.delete(child);
    if (critical && !stopping) stop(1);
  });
  return child;
}
async function main() {
  const env = {
    ...process.env,
    HOSTED: '1',
    C_HOST: '127.0.0.1',
    C_PORT: process.env.PORT === '5555' ? '5556' : '5555',
  };
  const db = new URL(env.DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(db.protocol)) throw Error();
  if (db.hostname.endsWith('.neon.tech')) {
    db.searchParams.set('sslmode', 'verify-full');
    env.DATABASE_URL = db.href;
  } else if (
    !['localhost', '127.0.0.1', 'db'].includes(db.hostname) &&
    !db.hostname.endsWith('.railway.internal')
  )
    throw Error();
  if (env.PUBLIC_ORIGIN) {
    const url = new URL(env.PUBLIC_ORIGIN);
    if (url.protocol !== 'https:' || url.origin !== env.PUBLIC_ORIGIN)
      throw Error();
  }
  // Ephemeral by default. A restart revokes sessions without deleting accounts.
  env.JWT_SECRET ||= randomBytes(48).toString('hex');
  if (env.JWT_SECRET.length < 32) throw Error();
  const migrate = launch(
    process.execPath,
    ['db/init.js'],
    { DATABASE_URL: env.DATABASE_URL },
    false,
  );
  const [code] = await once(migrate, 'exit');
  if (code !== 0) throw Error();
  launch('sekret_server', [env.C_PORT], { PATH: process.env.PATH });
  for (let i = 0; i < 60 && !stopping; i++) {
    const ready = await new Promise((resolve) => {
      const s = net.connect(Number(env.C_PORT), env.C_HOST);
      s.once('connect', () => {
        s.destroy();
        resolve(true);
      });
      s.once('error', () => resolve(false));
    });
    if (ready) {
      launch(process.execPath, ['--max-old-space-size=192', 'server.js'], env);
      return;
    }
    await delay(100);
  }
  throw Error();
}
main().catch(() => {
  console.error(
    'Startup failed. Check database, migration, origin and core readiness.',
  );
  stop(1);
});
